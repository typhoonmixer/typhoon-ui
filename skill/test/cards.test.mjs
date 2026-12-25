// Getting a card's details and paying a bill (scripts/cards.js, and the real shop commands against a
// fake Laso and a fake Base node): an agent is told the next step in every case, never left to guess.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { afterTopUp, moneyOf, planBill, waitForCredit, withoutCard } from "../typhoon-agentic-wallet/scripts/cards.js";
import { evmAddressOf, lasoSeedOf, serviceWalletKey } from "../typhoon-agentic-wallet/scripts/evm.js";
import { LasoError, LasoSessionFile } from "../typhoon-agentic-wallet/scripts/laso.js";
import { OrderBook } from "../typhoon-agentic-wallet/scripts/orders.js";
import { shopCommand } from "../typhoon-agentic-wallet/scripts/shop.js";

const SEED = `0x${"11".repeat(31)}`;
const PAN = "4111111111111111";
const DETAILS = { card_number: PAN, exp_month: "7", exp_year: "2031", cvv: "837", billing_address: null };
const OLD = { card_id: "rc_1", last4: "1111", status: "open", balance: 11.74, spend_limit: 11.74, reusable: true };

let server, url, world, dir;
before(async () => {
    server = createServer(async (req, res) => {
        let body = "";
        for await (const c of req) body += c;
        const u = new URL(req.url, "http://x");
        const send = (value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
        if (u.pathname === "/base") {
            const { method, id } = JSON.parse(body);
            return send({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x2105" : `0x${"0".repeat(64)}` });
        }
        world.calls.push(`${req.method} ${u.pathname}${u.search}`);
        const q = Object.fromEntries(u.searchParams);
        const h = world.laso[u.pathname];
        if (h === undefined) return send({ error: "not found" }, 404);
        const out = typeof h === "function" ? h(q, body ? JSON.parse(body) : undefined) : h;
        return out === null ? send({ error: "down" }, 500) : send(out);
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "typhoon-cards-"));
    // Signed in already (the sign-in itself is laso.test.mjs's).
    for (const kind of [1, 2, 4]) {
        const address = evmAddressOf(serviceWalletKey(lasoSeedOf(SEED), kind));
        new LasoSessionFile(dir, address).save({ address, idToken: "t", expiresAt: Date.now() + 3_600_000 });
    }
    world = {
        calls: [],
        lists: { Reloadable: [OLD], "Non-Reloadable U.S.": [], "Non-Reloadable International": [] },
        details: { card_details: DETAILS },
        laso: {
            "/get-card-data": (q) => (q.card_id ? { card_id: q.card_id, status: "open", balance: 11.74, ...(typeof world.details === "function" ? world.details(q) : world.details) } : world.lists[q.card_type] && { cards: world.lists[q.card_type] }),
            "/get-kyc-status": { verified: true },
            "/get-card-issuer-status": { status: "linked" },
            "/get-card-issuer-identity": { shared: true, status: "approved" },
            "/get-account-balance": { balance: 0 },
            "/get-card-deposit-address": { balance: 11.74, withdrawable: 11.74 },
            "/list-card-transactions": { transactions: [], top_ups: [] },
        },
    };
});

/** Runs a real shop command; what it prints, or the failure as the command line prints it. */
async function run(line, extra = {}) {
    const printed = [];
    const wallet = BigInt(evmAddressOf(serviceWalletKey(lasoSeedOf(SEED), 4)));
    const env = { TYPHOON_LASO_SEED: SEED, TYPHOON_LASO_URL: url, TYPHOON_BASE_RPC_URL: `${url}/base` };
    const failureOf = (e) => ({ ok: false, code: e.code ?? "ERROR", reason: e.message, final: e.final ?? false, next: e.next, cards: e.cards, tellHuman: e.tellHuman });
    const [command, ...args] = Array.isArray(line) ? line : line.split(" ");
    try {
        await shopCommand(command, args, {
            env: (name) => env[name] ?? "",
            print: (value, opts) => printed.push({ ...value, revealed: Boolean(opts?.reveal) }),
            failureOf,
            configDir: dir,
            realWorld: async () => ({ services: [{ kind: 4, wallet, maxUsdcPerPurchase: 100_000_000n, autoMaxUsdc: 0n }], profile: { deliveryAddress: "1 Rua A", email: "a@b.c" } }),
            mainnet: async () => { },
            vault: "0x5",
            appUrl: "https://app.example",
            fetch: async () => new Response(JSON.stringify({ rates: { BRL: 5.65 } })),
            ...extra,
        });
    }
    catch (e) {
        return failureOf(e);
    }
    process.exitCode = 0;
    return printed.at(-1);
}

test("card show, with nothing else, finds the only card that can pay and prints what a form asks for", async () => {
    const out = await run("card show");
    assert.deepEqual([out.ok, out.revealed, out.cardId, out.type, out.cardNumber, out.expiry, out.expMonth, out.cvv], [true, true, "rc_1", "reloadable", PAN, "07/31", "07", "837"]);
    assert.match(out.use, /payment form/);
});

test("a reloadable card has no billing address at Laso: the agent is told whose it is, and keeps it", async () => {
    const first = await run("card show --type reloadable");
    assert.equal(first.billingAddress, undefined);
    assert.match(first.billingAddressMissing, /never guess/);
    assert.match(first.tellHuman, /verified your identity/);
    await run(["reloadable", "billing", "--address", "1 Rua A, Rio"]);
    const then = await run("card show");
    assert.equal(then.billingAddress, "1 Rua A, Rio");
    assert.equal(then.billingAddressMissing, undefined);
    assert.equal(statSync(join(dir, "card-notes.json")).mode & 0o777, 0o600);
});

test("an id without its type is looked up; several cards ask which; none says what to do", async () => {
    world.lists["Non-Reloadable U.S."] = [{ card_id: "us_1", status: "ready", card_details: { card_number: PAN, available_balance: 25 } }];
    assert.equal((await run("card show --id us_1")).type, "usa");
    const many = await run("card show");
    assert.equal(many.code, "CARD_CHOICE");
    assert.deepEqual(many.cards.map((c) => [c.cardId, c.type]), [["rc_1", "reloadable"], ["us_1", "usa"]]);
    assert.equal(JSON.stringify(many).includes(PAN), false);
    assert.equal((await run("card show --id nope")).code, "CARD_NOT_FOUND");
    world.lists = { Reloadable: [], "Non-Reloadable U.S.": [], "Non-Reloadable International": [] };
    const none = await run("card show");
    assert.equal(none.code, "NO_CARD");
    assert.match(none.next, /reloadable plan/);
});

test("Laso not answering is never read as having no card", async () => {
    world.laso["/get-card-data"] = null;
    const out = await run("card show");
    assert.deepEqual([out.code, out.final], ["BALANCE_UNKNOWN", false]);
});

test("an issuer approval is asked of the human once, and its id is used the next time", async () => {
    world.details = (q) => (q.approval_id === "ap_1" ? { card_details: DETAILS } : { card_details: null, details_approval: { status: "pending", approval_id: "ap_1" } });
    const asked = await run("card show");
    assert.deepEqual([asked.code, asked.final], ["CARD_APPROVAL_NEEDED", false]);
    assert.match(asked.tellHuman, /email/);
    assert.equal((await run("card show")).cardNumber, PAN);
    assert.ok(world.calls.at(-1).includes("approval_id=ap_1"));
    world.details = { card_details: null, details_error: "issuer timeout" };
    assert.equal((await run("card show")).code, "CARD_DETAILS_UNAVAILABLE");
});

test("card pipe gives a program the card and no keys, and what it prints comes back without the card", async () => {
    process.env.TYPHOON_AGENT_KEY = "0xsecret";
    const script = "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const c=JSON.parse(s);console.log(c.cardNumber.replace(/(.{4})/g,'$1 '),c.cvv,c.expiry,process.env.TYPHOON_AGENT_KEY)})";
    const out = await run(["card", "pipe", "--type", "reloadable", "--", process.execPath, "-e", script]);
    delete process.env.TYPHOON_AGENT_KEY;
    assert.deepEqual([out.ok, out.exitCode, out.revealed], [true, 0, false]);
    assert.match(out.output, /\[card number\]\s+\[cvv\] 07\/31 undefined/);
    assert.equal(JSON.stringify(out).includes("837"), false);
    assert.equal(withoutCard("4111-1111-1111-1111 8370", { cardNumber: PAN, cvv: "837" }), "[card number] 8370");
});

test("the incident's bill, BRL 110 with $11.74 on the card: top up that card, only by what is missing", async () => {
    const plan = await run("reloadable plan --amount 110.00 --currency BRL --merchant Claude");
    assert.equal(plan.action, "fund");
    assert.deepEqual([plan.bill.estimateUsd, plan.neededUsd, plan.shortfallUsd, plan.addUsd], [19.47, 20.45, 8.71, 8.71]);
    assert.equal(plan.next, "typhoon-agent reloadable fund --amount 8.71 --merchant 'Claude'");
    assert.equal(world.calls.some((c) => c.startsWith("POST")), false);
    world.lists.Reloadable = [{ ...OLD, balance: 21.74 }];
    const paid = await run("reloadable plan --amount 110.00 --currency BRL --merchant Claude");
    assert.deepEqual([paid.action, paid.next], ["pay", "typhoon-agent card show --type reloadable --id rc_1"]);
});

test("the plan waits for money on its way, fails closed on an unknown balance, and respects the limit", async () => {
    const plan = () => run("reloadable plan --amount 20 --merchant Claude");
    world.laso["/list-card-transactions"] = { top_ups: [{ top_up_id: "tu", amount: 10, status: "delivered" }] };
    assert.equal((await plan()).action, "wait");
    world.laso["/list-card-transactions"] = { top_ups: [] };
    assert.equal((await run("reloadable plan --amount 500 --merchant Claude")).action, "over-limit");
    world.lists.Reloadable = [];
    assert.match((await plan()).next, / --create$/);
    world.laso["/get-card-deposit-address"] = null;
    assert.equal((await plan()).code, "BALANCE_UNKNOWN");
    const report = await run("reloadable balance");
    assert.deepEqual(report.unknown, ["card issuer balance"]);
    assert.equal(report.cardIssuer.balanceUsd, undefined);
});

test("a second card is never created by mistake: --create with an open card is refused before anything moves", async () => {
    const out = await run("reloadable fund --amount 22 --merchant Claude --create");
    assert.equal(out.code, "CARD_EXISTS");
    assert.match(out.next, /without --create/);
    assert.equal(existsSync(join(dir, "orders")), false);
});

test("a top-up is spendable only once credited, and then the card's command is next", async () => {
    let clock = 0;
    const states = ["paid", "delivered", "credited"];
    const laso = { call: async (_m, path) => (path === "/list-card-transactions" ? { top_ups: [{ top_up_id: "tu", status: states.length > 1 ? states.shift() : states[0] }] } : { cards: [{ ...OLD, balance: 21.74 }] }) };
    const opts = { laso, topUpId: "tu", status: "paid", now: () => clock, sleep: async (ms) => { clock += ms; } };
    const done = afterTopUp(await waitForCredit(opts), { amountText: "10" });
    assert.deepEqual([done.readyToSpend, done.card.balanceUsd, done.next], [true, 21.74, "typhoon-agent card show --type reloadable --id rc_1"]);
    states.splice(0, states.length, "delivered");
    const waiting = afterTopUp(await waitForCredit(opts), { amountText: "10" });
    assert.equal(waiting.readyToSpend, false);
    assert.match(waiting.message, /Never fund again/);
});

test("a release refused after its reservation: says where the money is, keeps why, and resumes the same order", async () => {
    const book = new OrderBook(dir);
    const reservation = { noteId: "1", bridge: {} };
    book.save({ id: "ord_0000000000aa", product: "reloadable-fund", path: "/fund-card-balance", query: { amount: "10" }, amountText: "10", price: "10000000", merchant: "Claude", createdAt: 1, state: "funding-reserved", funding: { bridge: { amount: "10064614", reserveTransaction: "0xabc", reservation } } });
    const released = [];
    const refuse = { releaseReservation: async (r) => { released.push(r); throw new LasoError("PROOF_REJECTED", "Starknet refused the proof", { final: true }); } };
    const resume = "reloadable fund --order ord_0000000000aa";
    const out = await run(resume, refuse);
    assert.deepEqual([out.code, out.reserved, out.reserveTransaction], ["PROOF_REJECTED", true, "0xabc"]);
    assert.match(out.money, /^\$10\.06 is reserved in the vault.*not paid/);
    assert.match(out.tellHuman, /safe/);
    assert.equal(out.resume, `typhoon-agent ${resume}`);
    assert.match(out.resumeWhen, /skill is updated/);
    const listed = (await run("orders")).orders[0];
    assert.deepEqual([listed.step, listed.lastFailure.code, listed.resume], ["funding-reserved", "PROOF_REJECTED", `typhoon-agent ${resume}`]);
    await run(resume, refuse);
    assert.deepEqual(released, [reservation, reservation]);
    assert.equal((await run("reloadable plan --amount 20 --merchant Claude")).action, "finish-order");
    assert.match(moneyOf({ state: "done" }), /shop is paid only once its own page says so/);
});

test("every command the instructions and the answers name exists", () => {
    const scripts = new URL("../typhoon-agentic-wallet/scripts/", import.meta.url);
    const code = ["shop.js", "cli.js", "typhoon-agent.mjs"].map((f) => readFileSync(new URL(f, scripts), "utf8")).join("\n");
    const said = [readFileSync(new URL("../SKILL.md", scripts), "utf8"), readFileSync(new URL("cards.js", scripts), "utf8"), code].join("\n");
    const commands = new Set([...said.matchAll(/typhoon-agent(?:\.mjs)? (card|reloadable|giftcard) ([a-z-]+)/g)].map((m) => m[2]));
    assert.ok(commands.has("pipe") && commands.has("plan"));
    for (const c of commands) assert.ok(code.includes(`case "${c}"`) || code.includes(`sub === "${c}"`), `no such command: ${c}`);
});
