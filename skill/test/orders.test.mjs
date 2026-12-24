// Real-world orders (scripts/orders.js): funded just in time, resumable, never paid twice; and the
// card data kept out of what the skill prints (scripts/redact.js).
//
//   node --test skill/test/*.test.mjs

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LasoError } from "../typhoon-agentic-wallet/scripts/laso.js";
import { OrderBook, ledgerCsv, runOrder } from "../typhoon-agentic-wallet/scripts/orders.js";
import { redactCardNumbers, redactTokens, withoutCardData } from "../typhoon-agentic-wallet/scripts/redact.js";

const WALLET = "0xF5A5E415061470A8b9137959180901aEa72450a4";

/** A world of fakes: Laso's quotes and payments, USDC on Base, the bridge, a clock. */
function world({ price = 25_000_000n, held = 0n, pay } = {}) {
    const w = {
        clock: 1_797_000_000_000,
        held,
        used: new Set(),
        paid: [],
        funded: [],
        caps: [],
        released: [],
        saved: [],
        ledger: [],
        cardStatus: "pending",
    };
    w.laso = {
        quote: async () => ({ challenge: {}, requirement: { amount: String(price) } }),
        authorize: () => ({ authorization: { nonce: `0x${(w.paid.length + 1).toString(16).padStart(64, "0")}`, validBefore: String(Math.floor(w.clock / 1000) + 300), value: String(price) }, header: "h" }),
        pay: async (_path, _query, payment) => {
            if (pay) return pay(w, payment);
            w.used.add(payment.authorization.nonce);
            w.held -= price;
            w.paid.push(payment.authorization.nonce);
            return { status: 200, body: { card: { card_id: "card_1", usd_amount: 25, status: "pending" } }, baseTransaction: "0xbase" };
        },
        call: async (_m, path) => {
            assert.equal(path, "/get-card-data");
            const s = w.cardStatus;
            w.cardStatus = "ready";
            return { card_id: "card_1", status: s, card_details: s === "ready" ? { card_number: "4111111111111111", available_balance: 25 } : null };
        },
    };
    w.base = {
        usdcBalance: async (a) => {
            assert.equal(a, WALLET);
            return w.held;
        },
        authorizationUsed: async (_a, nonce) => w.used.has(nonce),
    };
    w.deps = {
        laso: w.laso,
        base: w.base,
        wallet: WALLET,
        save: (o) => w.saved.push(JSON.parse(JSON.stringify(o))),
        record: (e) => w.ledger.push(e),
        bridgePlan: async (needed) => ({ amount: needed + 60_000n, maxFee: 60_000n }),
        // The owner's rules allow it (each test that checks them replaces this).
        clear: async () => ({ cap: undefined }),
        fund: async (needed, cap) => {
            w.caps.push(cap);
            w.funded.push(needed);
            w.held += needed; // Circle delivers (in the test, at once)
            return { amount: (needed + 60_000n).toString(), maxFee: "60000", reserveTransaction: "0xreserve", transactionHash: "0xrelease" };
        },
        release: async (r) => {
            w.released.push(r);
            w.held += 25_000_000n;
            return { transactionHash: "0xrelease2", amount: "25060000", maxFee: "60000" };
        },
        now: () => w.clock,
        sleep: async (ms) => {
            w.clock += ms;
        },
        pollMs: 1,
        readyPollMs: 1,
    };
    return w;
}
const usaOrder = (extra = {}) => ({ id: "ord_000000000001", product: "usa", path: "/get-card", query: { amount: "25", format: "json", wait: "true" }, amountText: "25", maxPrice: "25000000", createdAt: 1_797_000_000_000, state: "new", ...extra });

test("bridges only the shortfall, waits for it, pays, and waits for the card", async () => {
    const w = world({ held: 4_000_000n });
    const order = await runOrder(usaOrder(), w.deps);
    assert.deepEqual(w.funded, [21_000_000n]);
    assert.equal(w.paid.length, 1);
    assert.equal(order.state, "done");
    assert.equal(order.result.cardId, "card_1");
    assert.equal(order.result.status, "ready");
    assert.equal(order.result.last4, "1111");
    assert.equal(order.funding.bridge.reserveTransaction, "0xreserve");
    // The ledger and the order file never hold the card number.
    assert.equal(w.ledger.length, 1);
    assert.equal(w.ledger[0].releaseTransaction, "0xrelease");
    assert.doesNotMatch(JSON.stringify(w.saved), /4111111111111111/);
    // The authorization's nonce was saved before the payment was sent.
    const paying = w.saved.find((o) => o.state === "paying");
    assert.equal(paying.payment.nonce, w.paid[0]);
});

test("enough USDC already on the service wallet: nothing is bridged", async () => {
    const w = world({ held: 30_000_000n });
    await runOrder(usaOrder(), w.deps);
    assert.deepEqual(w.funded, []);
    assert.equal(w.paid.length, 1);
});

test("a price above the most expected is refused before anything moves", async () => {
    const w = world({ price: 26_000_000n });
    await assert.rejects(runOrder(usaOrder(), w.deps), (e) => e.code === "LASO_PRICE_UNEXPECTED" && e.charged === false);
    assert.deepEqual(w.funded, []);
    assert.equal(w.paid.length, 0);
});

test("a bridge reserved but not sent: the next run sends that reservation, never a second bridge", async () => {
    const w = world();
    w.deps.fund = async () => {
        throw Object.assign(new Error("release failed"), { bridge: { amount: "25060000", maxFee: "60000", reserveTransaction: "0xreserve", reserved: true, retry: "typhoon-agent bridge-release …", reservation: { noteId: 7n, bridge: { amount: 25_060_000n } } } });
    };
    const order = usaOrder();
    await assert.rejects(runOrder(order, w.deps), /release failed/);
    assert.equal(order.state, "funding-reserved");
    assert.equal(order.funding.bridge.reservation.noteId, "7");
    const done = await runOrder(order, w.deps);
    assert.equal(w.released.length, 1);
    assert.equal(w.released[0].noteId, "7");
    assert.equal(done.state, "done");
    assert.equal(done.funding.bridge.transactionHash, "0xrelease2");
});

test("the answer to a payment is lost but USDC used it: the order is paid, never paid again", async () => {
    let lost = true;
    const w = world({
        held: 25_000_000n,
        pay: (w, payment) => {
            w.used.add(payment.authorization.nonce); // Laso submitted it…
            w.paid.push(payment.authorization.nonce);
            if (lost) throw new Error("socket hang up"); // …but the answer never came
            return { status: 200, body: { card: { card_id: "card_1", status: "pending" } } };
        },
    });
    w.deps.findPaid = async () => ({ cardId: "card_1", usdAmount: 25, status: "pending" });
    const order = usaOrder();
    await assert.rejects(runOrder(order, w.deps), /socket hang up/);
    assert.equal(order.state, "paying");
    lost = false;
    const done = await runOrder(order, w.deps);
    assert.equal(w.paid.length, 1, "paid exactly once");
    assert.equal(done.state, "done");
    assert.equal(done.result.cardId, "card_1");
});

test("the answer is lost and USDC did not use it: waits until it expired, then pays again", async () => {
    let fail = true;
    const w = world({
        held: 25_000_000n,
        pay: (w, payment) => {
            if (fail) {
                fail = false;
                throw new Error("timeout");
            }
            w.used.add(payment.authorization.nonce);
            w.paid.push(payment.authorization.nonce);
            return { status: 200, body: { card: { card_id: "card_2", status: "ready" } } };
        },
    });
    const order = usaOrder();
    await assert.rejects(runOrder(order, w.deps), /timeout/);
    const firstExpiry = Number(order.payment.validBefore) * 1000;
    const done = await runOrder(order, w.deps);
    assert.ok(w.clock >= firstExpiry, "waited for the first authorization to expire");
    assert.equal(w.paid.length, 1);
    assert.equal(done.result.cardId, "card_2");
});

test("Laso says nothing was charged: the order goes back to funded, to try again later", async () => {
    const w = world({
        held: 25_000_000n,
        pay: () => {
            throw new LasoError("LASO_CARD_UNAVAILABLE", "no cards", { charged: false });
        },
    });
    const order = usaOrder();
    await assert.rejects(runOrder(order, w.deps), (e) => e.code === "LASO_CARD_UNAVAILABLE");
    assert.equal(order.state, "funded");
    assert.equal(order.payment, undefined);
});

test("the owner's rules come before anything moves: refused, or waiting for an approval", async () => {
    // The service is off (or the purchase above its max): the order fails, nothing is bridged or paid.
    const off = world();
    off.deps.clear = async (order, { step }) => {
        step("failed", { error: { code: "TY_SERVICE_OFF" } });
        throw new LasoError("TY_SERVICE_OFF", "off", { final: true, charged: false });
    };
    const refused = usaOrder();
    await assert.rejects(runOrder(refused, off.deps), (e) => e.code === "TY_SERVICE_OFF");
    assert.equal(refused.state, "failed");
    assert.deepEqual(off.funded, []);
    assert.equal(off.paid.length, 0);

    // Approval needed: the order waits (its intent saved), nothing moves; once approved, it bridges
    // within the approval.
    const w = world();
    let approved = false;
    const seen = [];
    w.deps.clear = async (order, { price, bridge, step }) => {
        seen.push({ price, bridge });
        if (!approved) {
            step("awaiting-approval", { intent: { kind: 1, maxUsdc: "25070000", order: order.id, what: "USA prepaid card, $25" } });
            throw new LasoError("APPROVAL_NEEDED", "ask", { final: false, charged: false });
        }
        step("quoted", { approval: { maxUsdc: "25070000" } });
        return { cap: 25_070_000n };
    };
    const order = usaOrder();
    await assert.rejects(runOrder(order, w.deps), (e) => e.code === "APPROVAL_NEEDED" && e.charged === false);
    assert.equal(order.state, "awaiting-approval");
    assert.equal(order.intent.maxUsdc, "25070000");
    assert.deepEqual(w.funded, []);
    // What the rules were asked about: the price and the bridge it takes (Circle's fee cap included).
    assert.equal(seen[0].price, 25_000_000n);
    assert.equal(seen[0].bridge.amount, 25_060_000n);
    approved = true;
    const done = await runOrder(order, w.deps);
    assert.equal(done.state, "done");
    assert.deepEqual(w.caps, [25_070_000n]);
    assert.equal(w.paid.length, 1);
    assert.equal(done.approval.maxUsdc, "25070000");
});

test("a debit card payout's link is shown, never saved", async () => {
    const w = world({ price: 11_000_000n, held: 20_000_000n, pay: (world, payment) => {
        world.used.add(payment.authorization.nonce);
        world.paid.push(payment.authorization.nonce);
        return { status: 200, body: { amount: 10, currency: "USD", redemption_url: "https://redeem.example/secret-link" } };
    } });
    const order = await runOrder({ id: "ord_000000000002", product: "push", path: "/get-push-to-card", query: { amount: "10", currency: "USD" }, amountText: "10", maxPrice: "11000000", createdAt: 1, state: "new" }, w.deps);
    assert.equal(order.state, "done");
    assert.equal(order.redemptionUrl, "https://redeem.example/secret-link");
    assert.doesNotMatch(JSON.stringify(w.saved), /secret-link/);
    assert.doesNotMatch(JSON.stringify(w.ledger), /secret-link/);
});

test("orders, ledger and frozen services are private files", () => {
    const dir = mkdtempSync(join(tmpdir(), "typhoon-orders-"));
    const book = new OrderBook(dir);
    const order = usaOrder({ id: book.newId(), state: "quoted" });
    book.save(order);
    assert.equal(statSync(book.path(order.id)).mode & 0o777, 0o600);
    assert.equal(book.running().length, 1);
    book.record({ at: "2026-12-19T00:00:00.000Z", type: "purchase", order: order.id, product: "usa", amount: "25", chargedUsdc: "25000000", bridged: "25060000", circleFeeCap: "60000", last4: "1111" });
    book.record({ at: "2026-12-19T00:01:00.000Z", type: "note", order: order.id, merchant: "Shop, Inc.", reference: "A-1" });
    assert.equal(statSync(join(dir, "ledger.jsonl")).mode & 0o777, 0o600);
    const csv = ledgerCsv(book.ledger()).split("\n");
    assert.equal(csv.length, 2);
    assert.match(csv[1], /"Shop, Inc\.",25,25\.00,25\.06,0\.06,,A-1,1111/);
    // Running orders are per service: a gift card can be bought while a USA card order runs.
    assert.equal(book.running(1).length, 1);
    assert.equal(book.running(3).length, 0);
    book.freeze(4, "a charge of $9.99 by UNKNOWN");
    assert.equal(statSync(join(dir, "frozen.json")).mode & 0o777, 0o600);
    assert.match(JSON.parse(readFileSync(join(dir, "frozen.json"), "utf8"))["4"].why, /UNKNOWN/);
    book.unfreeze(4);
    assert.deepEqual(book.frozen(), {});
    assert.throws(() => book.path("../etc/passwd"), /not an order id/);
});

test("card data never prints outside card show", () => {
    const answer = { card: { card_details: { card_number: "4111111111111111", cvv: "123", exp_month: "12" } }, gift: { redemption_code: "ABCD", pin_code: null } };
    const out = JSON.stringify(withoutCardData(answer));
    assert.doesNotMatch(out, /4111|"123"|ABCD/);
    assert.match(out, /"exp_month":"12"/);
    assert.equal(redactCardNumbers("paid with 4111-1111-1111-1111 ok"), "paid with [card number] ok");
    // Amounts in base units are not card numbers.
    assert.equal(redactCardNumbers("fee 9500000000000000000"), "fee 9500000000000000000");
    assert.equal(redactTokens("Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIweGFiYyJ9.c2lnbmF0dXJlc2ln"), "Bearer [redacted token]");
});
