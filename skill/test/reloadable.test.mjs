// Reloadable card (scripts/reloadable.js, services.js, orders.js): one-time onboarding,
// pre-flight gating, read-only balance reporting, idempotent funding + Laso account balance
// recovery, and single-step fund + create card flows.
//
//   node --test ../test/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { Laso, LasoError } from "../typhoon-agentic-wallet/scripts/laso.js";
import { runOrder } from "../typhoon-agentic-wallet/scripts/orders.js";
import {
    assertReloadableReady,
    checkReloadableAlreadyFunded,
    fundReloadableFromAccountBalance,
    readReloadableBalance,
    runReloadableSetup,
    tryAutoFundFromLasoBalance,
    waitAndCreateReloadableCard,
    withdrawReloadableBalance,
} from "../typhoon-agentic-wallet/scripts/reloadable.js";
import { checkRoute, serviceById } from "../typhoon-agentic-wallet/scripts/services.js";

const WALLET = "0x18a952d2Cc5b96118e85e1fDf4299eb4dA7013dF";

/** Fake Laso client recording every call and serving programmable route handlers. */
function fakeLaso(handlers = {}) {
    const calls = [];
    const laso = {
        calls,
        call: async (method, path, opts = {}) => {
            calls.push({ method, path, opts });
            const key = `${method} ${path}`;
            const handler = handlers[key] ?? handlers[path];
            if (!handler)
                throw new Error(`unexpected Laso call: ${key}`);
            return typeof handler === "function" ? handler(opts, calls) : handler;
        },
    };
    return laso;
}

test("services.js allows /get-card-deposit-address and /submit-card-issuer-identity on subscriptions (kind 4) only", () => {
    const subs = serviceById("subscriptions");
    const usa = serviceById("usa-card");
    checkRoute(subs, "/get-card-deposit-address");
    checkRoute(subs, "/submit-card-issuer-identity");
    checkRoute(subs, "/fund-card-from-account-balance");
    checkRoute(subs, "/get-account-balance");
    assert.throws(() => checkRoute(subs, "/get-card-deposit-address", { paid: true }), /TY_SERVICE_ROUTE/);
    assert.throws(() => checkRoute(subs, "/submit-card-issuer-identity", { paid: true }), /TY_SERVICE_ROUTE/);
    assert.throws(() => checkRoute(usa, "/get-card-deposit-address"), /TY_SERVICE_ROUTE/);
    assert.throws(() => checkRoute(usa, "/submit-card-issuer-identity"), /TY_SERVICE_ROUTE/);
});

test("reloadable setup: KYC unverified returns kycUrl and plain human guidance", async () => {
    const laso = fakeLaso({
        "GET /get-kyc-status": { verified: false, status: "not_started" },
        "GET /get-kyc-link": { kyc_url: "https://laso.finance/kyc/abc", expires_in: 900 },
    });
    const out = await runReloadableSetup(laso);
    assert.equal(out.ok, true);
    assert.equal(out.ready, false);
    assert.equal(out.step, "kyc");
    assert.equal(out.kycUrl, "https://laso.finance/kyc/abc");
    assert.match(out.tellHuman, /https:\/\/laso\.finance\/kyc\/abc/);
    assert.doesNotMatch(out.tellHuman, /typhoon-agent|reloadable setup/i);
});

test("reloadable setup: KYC green + issuer not_started auto-calls POST /start-card-issuer-link", async () => {
    const laso = fakeLaso({
        "GET /get-kyc-status": { verified: true, status: "verified" },
        "GET /get-card-issuer-status": { status: "not_started" },
        "POST /start-card-issuer-link": ({ body, idempotencyKey }) => {
            assert.deepEqual(body, {});
            assert.ok(idempotencyKey);
            return { status: "code_sent", sent_to: "e***@example.com" };
        },
    });
    const out = await runReloadableSetup(laso);
    assert.equal(out.ready, false);
    assert.equal(out.step, "issuer-code");
    assert.equal(out.sentTo, "e***@example.com");
    assert.match(out.tellHuman, /6-digit/);
    assert.ok(out.tellHuman.includes("e***@example.com"));
    assert.doesNotMatch(out.tellHuman, /dashboard|typhoon-agent/i);
});

test("reloadable setup: no email on file asks for contact, then --email sends code", async () => {
    const laso1 = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "not_started" },
        "POST /start-card-issuer-link": () => {
            throw new LasoError("LASO_REFUSED", "/start-card-issuer-link: email or phone required", { status: 400, final: true, charged: false });
        },
    });
    const askContact = await runReloadableSetup(laso1);
    assert.equal(askContact.step, "issuer-contact");
    assert.equal(askContact.ready, false);

    const laso2 = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "not_started" },
        "POST /start-card-issuer-link": ({ body }) => {
            assert.deepEqual(body, { email: "alice@example.com" });
            return { status: "code_sent", sent_to: "a***@example.com" };
        },
    });
    const sent = await runReloadableSetup(laso2, { email: "alice@example.com" });
    assert.equal(sent.step, "issuer-code");
    assert.equal(sent.sentTo, "a***@example.com");
});

test("reloadable setup: --code requires --consent, and --code --consent chains verify + share in one command", async () => {
    const lasoNoConsent = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "code_sent" },
    });
    await assert.rejects(
        runReloadableSetup(lasoNoConsent, { code: "123456", consent: false }),
        (e) => e.code === "CONSENT_REQUIRED" && e.charged === false,
    );

    const laso = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "code_sent" },
        "POST /verify-card-issuer-link": ({ body }) => {
            assert.deepEqual(body, { code: "123456", consent_accepted: true });
            return { status: "linked" };
        },
        "GET /get-card-issuer-identity": { shared: false, status: "not_started" },
        "POST /share-card-issuer-identity": ({ body }) => {
            assert.deepEqual(body, { consent_accepted: true, holder_ip: "203.0.113.24" });
            return { shared: true, status: "approved" };
        },
    });
    const out = await runReloadableSetup(laso, {
        code: "123456",
        consent: true,
        resolveIp: async () => "203.0.113.24",
    });
    assert.equal(out.ready, true);
    assert.equal(out.step, "ready");
    assert.equal(out.issuerStatus, "linked");
    assert.equal(out.identityShared, true);
    assert.equal(out.identityStatus, "approved");
    assert.deepEqual(
        laso.calls.map((c) => `${c.method} ${c.path}`),
        [
            "GET /get-kyc-status",
            "GET /get-card-issuer-status",
            "POST /verify-card-issuer-link",
            "GET /get-card-issuer-identity",
            "POST /share-card-issuer-identity",
        ],
    );
});

test("reloadable setup: already linked with unshared identity goes straight to share on --consent, and handles needs_information -> --fields", async () => {
    const laso1 = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: false, status: "not_started" },
        "POST /share-card-issuer-identity": ({ body }) => {
            assert.equal(body.holder_ip, "198.51.100.7");
            return {
                shared: true,
                status: "needs_information",
                required_fields: ["national_id_number", "phone_number"],
                prefill: { address_country: "BR" },
                verification_url: "https://issuer.example/verify/1",
            };
        },
    });
    const needsInfo = await runReloadableSetup(laso1, { consent: true, holderIp: "198.51.100.7" });
    assert.equal(needsInfo.ready, false);
    assert.equal(needsInfo.step, "identity-fields");
    assert.deepEqual(needsInfo.requiredFields, ["national_id_number", "phone_number"]);
    assert.equal(needsInfo.verificationUrl, "https://issuer.example/verify/1");

    const laso2 = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "needs_information", required_fields: ["national_id_number"] },
        "POST /submit-card-issuer-identity": ({ body }) => {
            assert.deepEqual(body, { fields: { national_id_number: "12345678909" }, holder_ip: "198.51.100.7" });
            return { shared: true, status: "approved" };
        },
    });
    const approved = await runReloadableSetup(laso2, {
        fields: { national_id_number: "12345678909" },
        holderIp: "198.51.100.7",
    });
    assert.equal(approved.ready, true);
    assert.equal(approved.step, "ready");
});

test("pre-flight gate blocks before bridging when KYC unverified, issuer unlinked, or identity unapproved", async () => {
    // 1. KYC unverified
    const kycOff = fakeLaso({
        "GET /get-kyc-status": { verified: false },
        "GET /get-card-issuer-status": { status: "kyc_required", kyc_url: "https://laso.finance/kyc/1" },
    });
    await assert.rejects(
        assertReloadableReady(kycOff),
        (e) => e.code === "RELOADABLE_SETUP_REQUIRED" && e.charged === false && e.kycUrl === "https://laso.finance/kyc/1" && !/typhoon-agent/.test(e.tellHuman),
    );

    // 2. Issuer unlinked
    const issuerUnlinked = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "not_started" },
    });
    await assert.rejects(
        assertReloadableReady(issuerUnlinked),
        (e) => e.code === "RELOADABLE_SETUP_REQUIRED" && e.charged === false && e.setup.issuerStatus === "not_started",
    );

    // 3. Issuer linked, identity not shared
    const idNotShared = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: false, status: "not_started" },
    });
    await assert.rejects(
        assertReloadableReady(idNotShared),
        (e) => e.code === "RELOADABLE_SETUP_REQUIRED" && e.charged === false && e.setup.identityShared === false,
    );

    // 4. Identity pending
    const idPending = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "pending" },
    });
    await assert.rejects(
        assertReloadableReady(idPending),
        (e) => e.code === "RELOADABLE_SETUP_REQUIRED" && e.final === false && e.charged === false,
    );

    // 5. All 3 green -> passes
    const readyLaso = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "approved" },
    });
    const state = await assertReloadableReady(readyLaso);
    assert.equal(state.ready, true);
});

test("reloadable balance reports Base USDC, Laso account balance, card issuer balance/withdrawable, top-ups, open cards, and setup", async () => {
    const laso = fakeLaso({
        "GET /get-account-balance": { balance: 12.5 },
        "GET /get-kyc-status": { verified: true, status: "verified" },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "approved" },
        "GET /get-card-deposit-address": { balance: 40, withdrawable: 35 },
        "GET /list-card-transactions": {
            top_ups: [{ top_up_id: "tu_1", amount: 40, status: "credited", created_at: 1_797_000_000_000 }],
        },
        "GET /get-card-data": {
            cards: [
                { card_id: "c_open", last4: "4242", expiry: "12/29", status: "open", balance: 40, spend_limit: 40, reusable: true },
                { card_id: "c_closed", last4: "0000", expiry: "01/27", status: "closed", balance: 0, spend_limit: 10, reusable: false },
            ],
        },
    });
    const base = { usdcBalance: async () => 5_250_000n };
    const report = await readReloadableBalance({ laso, base, wallet: WALLET });
    assert.equal(report.ok, true);
    assert.equal(report.baseWalletUsdc, "5.25");
    assert.equal(report.accountBalance, 12.5);
    assert.equal(report.lasoAccountBalanceUsd, 12.5);
    assert.deepEqual(report.cardIssuer, { balanceUsd: 40, withdrawableUsd: 35 });
    assert.equal(report.topUps.length, 1);
    assert.equal(report.topUps[0].topUpId, "tu_1");
    assert.equal(report.topUps[0].status, "credited");
    assert.equal(report.openCards.length, 1);
    assert.equal(report.openCards[0].cardId, "c_open");
    assert.equal(report.cards.length, 2);
    assert.equal(report.setup.ready, true);
    assert.equal(report.setup.kyc.verified, true);
    assert.equal(report.setup.issuer.status, "linked");
    assert.equal(report.setup.identity.status, "approved");
});

test("idempotent reloadable fund: in-flight or settled top-up completes order without retrying x402 payment", async () => {
    let quoteCalls = 0;
    let payCalls = 0;
    const laso = fakeLaso({
        "GET /list-card-transactions": {
            top_ups: [{ top_up_id: "tu_live", amount: 25, status: "bridging", created_at: 1_797_000_005_000 }],
        },
        "GET /get-card-deposit-address": { balance: 0, withdrawable: 0 },
        "GET /get-account-balance": { balance: 0 },
    });
    laso.quote = async () => { quoteCalls++; throw new Error("should not quote"); };
    laso.authorize = () => { throw new Error("should not authorize"); };
    laso.pay = async () => { payCalls++; throw new Error("should not pay"); };

    const base = { usdcBalance: async () => 0n };
    const order = {
        id: "ord_0000000000aa",
        product: "reloadable-fund",
        path: "/fund-card-balance",
        query: { amount: "25" },
        amountText: "25",
        price: "25000000",
        createdAt: 1_797_000_000_000,
        state: "funded",
    };
    const saved = [];
    const ledger = [];
    const done = await runOrder(order, {
        laso,
        base,
        wallet: WALLET,
        save: (o) => saved.push(o.state),
        record: (e) => ledger.push(e),
        checkAlreadyFunded: (o) => checkReloadableAlreadyFunded({ laso, base, wallet: WALLET, order: o }),
        now: () => 1_797_000_010_000,
    });
    assert.equal(done.state, "done");
    assert.equal(done.result.topUpId, "tu_live");
    assert.equal(done.result.status, "bridging");
    assert.equal(done.result.recoveredFrom, "existing-top-up");
    assert.equal(quoteCalls, 0);
    assert.equal(payCalls, 0);
    assert.equal(ledger.length, 1);
});

test("idempotent reloadable fund: Base wallet already spent and issuer balance covers order -> completes without x402 retry", async () => {
    const laso = fakeLaso({
        "GET /list-card-transactions": { top_ups: [] },
        "GET /get-card-deposit-address": { balance: 30, withdrawable: 30 },
        "GET /get-account-balance": { balance: 0 },
    });
    const base = { usdcBalance: async () => 100_000n }; // $0.10 left on Base
    const order = {
        id: "ord_0000000000bb",
        product: "reloadable-fund",
        amountText: "30",
        price: "30000000",
        createdAt: 1_797_000_000_000,
        state: "funded",
    };
    const recovered = await checkReloadableAlreadyFunded({ laso, base, wallet: WALLET, order });
    assert.equal(recovered.status, "credited");
    assert.equal(recovered.issuerBalanceUsd, 30);
    assert.equal(recovered.recoveredFrom, "issuer-balance");
});

test("idempotent reloadable fund: Base wallet already spent into Laso account balance -> auto-recovers via free POST /fund-card-from-account-balance", async () => {
    const laso = fakeLaso({
        "GET /list-card-transactions": { top_ups: [] },
        "GET /get-card-deposit-address": { balance: 0, withdrawable: 0 },
        "GET /get-account-balance": { balance: 25 },
        "POST /fund-card-from-account-balance": ({ body, idempotencyKey }) => {
            assert.deepEqual(body, { amount: 25 });
            assert.equal(idempotencyKey, "typhoon-recover-ord_0000000000cc");
            return { top_up_id: "tu_rec", status: "queued", funded_usd: 25 };
        },
    });
    const base = { usdcBalance: async () => 0n };
    const order = {
        id: "ord_0000000000cc",
        product: "reloadable-fund",
        amountText: "25",
        price: "25000000",
        createdAt: 1_797_000_000_000,
        state: "funded",
    };
    const recovered = await checkReloadableAlreadyFunded({ laso, base, wallet: WALLET, order });
    assert.equal(recovered.topUpId, "tu_rec");
    assert.equal(recovered.status, "queued");
    assert.equal(recovered.recoveredFrom, "laso-account-balance");
});

test("fundReloadableFromAccountBalance checks setup + account balance and calls free /fund-card-from-account-balance", async () => {
    const lasoOk = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "approved" },
        "GET /get-account-balance": { balance: 50 },
        "POST /fund-card-from-account-balance": ({ body }) => {
            assert.deepEqual(body, { amount: 25 });
            return { top_up_id: "tu_free", status: "credited", funded_usd: 25 };
        },
    });
    const res = await fundReloadableFromAccountBalance({ laso: lasoOk, amountText: "25" });
    assert.equal(res.topUpId, "tu_free");
    assert.equal(res.fundedUsd, 25);

    const lasoLow = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "approved" },
        "GET /get-account-balance": { balance: 5 },
    });
    await assert.rejects(
        fundReloadableFromAccountBalance({ laso: lasoLow, amountText: "25" }),
        (e) => e.code === "LASO_ACCOUNT_BALANCE_LOW" && e.charged === false,
    );
});

test("reloadable fund --create: polls until balance >= amount, creates reusable card by default, supports --single-use, and handles confirming timeout", async () => {
    // 1. Polls twice then creates reusable card (default reusable: true)
    let polls = 0;
    let clock = 1_797_000_000_000;
    const lasoReusable = fakeLaso({
        "GET /get-card-deposit-address": () => {
            polls++;
            return { balance: polls >= 2 ? 25 : 0, withdrawable: polls >= 2 ? 25 : 0 };
        },
        "POST /create-reloadable-card": ({ body }) => {
            assert.deepEqual(body, { usd_amount: 25, reusable: true });
            return { card: { card_id: "rc_1", last4: "9876", expiry: "10/29", status: "open", balance: 25, spend_limit: 25, reusable: true } };
        },
    });
    const created = await waitAndCreateReloadableCard({
        laso: lasoReusable,
        wallet: WALLET,
        amountText: "25",
        reusable: true,
        pollMs: 1_000,
        timeoutMs: 10_000,
        now: () => clock,
        sleep: async (ms) => { clock += ms; },
    });
    assert.equal(created.created, true);
    assert.equal(polls, 2);
    assert.equal(created.card.cardId, "rc_1");
    assert.equal(created.card.reusable, true);
    assert.equal(created.next, "typhoon-agent card show --type reloadable --id rc_1");

    // 2. --single-use passes reusable: false
    const lasoSingle = fakeLaso({
        "GET /get-card-deposit-address": { balance: 15 },
        "POST /create-reloadable-card": ({ body }) => {
            assert.deepEqual(body, { usd_amount: 15, reusable: false });
            return { card: { card_id: "rc_single", last4: "1234", expiry: "10/29", status: "open", balance: 15, spend_limit: 15, reusable: false } };
        },
    });
    const single = await waitAndCreateReloadableCard({
        laso: lasoSingle,
        wallet: WALLET,
        amountText: "15",
        reusable: false,
        pollMs: 100,
        timeoutMs: 1_000,
    });
    assert.equal(single.created, true);
    assert.equal(single.card.cardId, "rc_single");
    assert.equal(single.card.reusable, false);

    // 3. Timeout while still confirming returns clean next command without error
    let tClock = 1_797_000_000_000;
    const lasoSlow = fakeLaso({
        "GET /get-card-deposit-address": { balance: 0 },
    });
    const timedOut = await waitAndCreateReloadableCard({
        laso: lasoSlow,
        wallet: WALLET,
        amountText: "25",
        reusable: true,
        pollMs: 1_000,
        timeoutMs: 2_000,
        now: () => tClock,
        sleep: async (ms) => { tClock += ms; },
    });
    assert.equal(timedOut.created, false);
    assert.equal(timedOut.confirming, true);
    assert.equal(timedOut.neededUsd, 25);
    assert.equal(timedOut.next, "typhoon-agent reloadable create --amount 25 --reusable");
});

test("services.js allows /get-account-balance on subscriptions (kind 4), venmo-paypal (kind 5), and bank (kind 6) via COMMON_ROUTES", () => {
    for (const id of ["subscriptions", "venmo-paypal", "bank"]) {
        const s = serviceById(id);
        checkRoute(s, "/get-account-balance");
        assert.throws(() => checkRoute(s, "/get-account-balance", { paid: true }), /TY_SERVICE_ROUTE/);
    }
});

test("reloadable fund --amount 25 --create auto-uses Laso accountBalance (>= 25) with zero bridge and zero x402 payment", async () => {
    let bridgeCalls = 0;
    let x402Calls = 0;
    const laso = fakeLaso({
        "GET /get-account-balance": { balance: 30 },
        "POST /fund-card-from-account-balance": ({ body }) => {
            assert.deepEqual(body, { amount: 25 });
            return { top_up_id: "tu_auto", status: "credited", funded_usd: 25 };
        },
        "GET /get-card-deposit-address": { balance: 25, withdrawable: 25 },
        "POST /create-reloadable-card": ({ body }) => {
            assert.deepEqual(body, { usd_amount: 25, reusable: true });
            return { card: { card_id: "rc_auto", last4: "5555", expiry: "11/29", status: "open", balance: 25, spend_limit: 25, reusable: true } };
        },
    });
    laso.quote = async () => { x402Calls++; throw new Error("should not quote x402"); };
    laso.pay = async () => { x402Calls++; throw new Error("should not pay x402"); };

    const out = await tryAutoFundFromLasoBalance({
        laso,
        wallet: WALLET,
        amountText: "25",
        create: true,
        reusable: true,
        pollMs: 10,
        timeoutMs: 1_000,
    });
    assert.ok(out);
    assert.equal(out.ok, true);
    assert.equal(out.fundedFrom, "laso-account-balance");
    assert.equal(out.bridged, false);
    assert.equal(out.topUpId, "tu_auto");
    assert.equal(out.cardId, "rc_auto");
    assert.equal(out.next, "typhoon-agent card show --type reloadable --id rc_auto");
    assert.equal(bridgeCalls, 0);
    assert.equal(x402Calls, 0);
    assert.ok(!laso.calls.some((c) => c.path === "/get-auth-link"));

    // When accountBalance < 25, returns undefined so normal bridge + x402 flow runs.
    const lasoLow = fakeLaso({ "GET /get-account-balance": { balance: 10 } });
    const skipped = await tryAutoFundFromLasoBalance({
        laso: lasoLow,
        wallet: WALLET,
        amountText: "25",
        create: true,
    });
    assert.equal(skipped, undefined);
});

test("needs_information: in-chat --fields is the primary path, verificationUrl only an optional secondary link", async () => {
    const primary = (out) => {
        assert.match(out.tellHuman, /Please share them with me here/);
        assert.match(out.tellHuman, /national ID or tax ID/);
        assert.match(out.tellHuman, /CPF/);
        assert.match(out.tellHuman, /SSN/);
        assert.match(out.tellHuman, /phone number with its country code/);
        assert.match(out.tellHuman, /name and address already saved/);
        assert.doesNotMatch(out.tellHuman, /typhoon-agent/);
        assert.match(out.next, /in chat/);
        assert.match(out.next, /reloadable setup --fields/);
        assert.match(out.next, /optional secondary link only/);
        assert.ok(out.tellHuman.indexOf("share them with me here") < out.tellHuman.indexOf(out.verificationUrl));
        assert.match(out.tellHuman, /If you prefer, you can also enter them on this page/);
    };
    const url = "https://api.agentcard.sh/kyc/verify?token=abc";
    const setupLaso = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "needs_information", required_fields: ["national_id_number", "phone_number"], verification_url: url },
    });
    const setup = await runReloadableSetup(setupLaso);
    assert.equal(setup.step, "identity-fields");
    assert.equal(setup.verificationUrl, url);
    primary(setup);

    const gateLaso = fakeLaso({
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "needs_information", required_fields: ["national_id_number", "phone_number"], verification_url: url },
    });
    await assert.rejects(assertReloadableReady(gateLaso), (e) => {
        assert.equal(e.code, "RELOADABLE_SETUP_REQUIRED");
        assert.equal(e.verificationUrl, url);
        primary(e);
        return true;
    });
});

// ------------------------------------------------------------------------------------------------
// Reloadable card withdrawal & airtight checkRoute security invariant
// ------------------------------------------------------------------------------------------------

const OTHER_WALLET = "0x610dB96c9bc1ac1EAD5DC54e353cdF198b869eBb";

test("checkRoute allows /withdraw-card-balance to own Laso balance or own Base wallet w_k only", () => {
    const subs = serviceById("subscriptions");
    const usa = serviceById("usa-card");

    // Allowed: omit destination (returns to Laso account balance)
    checkRoute(subs, "/withdraw-card-balance", { body: { amount: 18.73 } });
    // Allowed: exact match to own derived Base wallet w_k (case-insensitive)
    checkRoute(subs, "/withdraw-card-balance", { body: { amount: 18.73, destination_address: WALLET }, wallet: WALLET });
    checkRoute(subs, "/withdraw-card-balance", { body: { amount: 18.73, destination_address: WALLET.toLowerCase() }, wallet: WALLET });
    // Allowed: explicit Base chain and USDC token
    checkRoute(subs, "/withdraw-card-balance", {
        body: { amount: 18.73, destination_address: WALLET, chain: "base", token: "USDC" },
        wallet: WALLET,
    });
    checkRoute(subs, "/withdraw-card-balance", {
        body: { amount: 18.73, destination_address: WALLET, network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
        wallet: WALLET,
    });

    // Hard-rejected: /withdraw (Solana-only) is off every service's route list
    assert.throws(() => checkRoute(subs, "/withdraw", { body: { amount: 10 }, wallet: WALLET }), /TY_SERVICE_ROUTE/);
    assert.throws(() => checkRoute(usa, "/withdraw", { body: { amount: 10 }, wallet: OTHER_WALLET }), /TY_SERVICE_ROUTE/);
    // Hard-rejected: /withdraw-card-balance on another service or as paid route
    assert.throws(() => checkRoute(usa, "/withdraw-card-balance", { body: { amount: 10 }, wallet: OTHER_WALLET }), /TY_SERVICE_ROUTE/);
    assert.throws(() => checkRoute(subs, "/withdraw-card-balance", { paid: true, body: { amount: 10 }, wallet: WALLET }), /TY_SERVICE_ROUTE/);

    // Hard-rejected: missing w_k wallet context when destination is supplied
    assert.throws(() => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, destination_address: WALLET } }), /TY_SERVICE_ROUTE/);

    // Hard-rejected: any third-party address under any destination/address/recipient/to/wallet/target/payout/solana key (body, query, or nested)
    const destKeys = [
        "destination_address", "destinationAddress", "destination", "address",
        "recipient", "recipient_address", "to", "to_address",
        "wallet", "wallet_address", "payout_address", "target", "solana_address",
    ];
    for (const key of destKeys) {
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, [key]: OTHER_WALLET }, wallet: WALLET }),
            (e) => e.code === "TY_SERVICE_ROUTE" && e.charged === false,
            `expected body.${key} with third-party address to be rejected`,
        );
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { query: { [key]: OTHER_WALLET }, wallet: WALLET }),
            (e) => e.code === "TY_SERVICE_ROUTE" && e.charged === false,
            `expected query.${key} with third-party address to be rejected`,
        );
    }
    assert.throws(
        () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, nested: { destination_address: OTHER_WALLET } }, wallet: WALLET }),
        /TY_SERVICE_ROUTE/,
    );

    // Hard-rejected: non-Base chain / network
    for (const badChain of ["ethereum", "arbitrum", "polygon", "solana", "optimism", 1, 137, ""]) {
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, destination_address: WALLET, chain: badChain }, wallet: WALLET }),
            /only Base network/,
            `expected chain=${badChain} to be rejected`,
        );
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, destination_address: WALLET, network: badChain }, wallet: WALLET }),
            /only Base network/,
        );
    }

    // Hard-rejected: non-USDC token / currency / asset
    for (const badToken of ["USDT", "ETH", "DAI", "SOL", "WETH", ""]) {
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, destination_address: WALLET, token: badToken }, wallet: WALLET }),
            /only USDC/,
            `expected token=${badToken} to be rejected`,
        );
        assert.throws(
            () => checkRoute(subs, "/withdraw-card-balance", { body: { amount: 10, destination_address: WALLET, currency: badToken }, wallet: WALLET }),
            /only USDC/,
        );
    }
});

test("Laso.call() enforces own Base wallet w_k on /withdraw-card-balance before any HTTP request is sent", async () => {
    let fetchCalls = 0;
    const laso = new Laso({
        service: serviceById("subscriptions"),
        privateKey: 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn,
        send: async () => {
            fetchCalls++;
            throw new Error("network should never be reached");
        },
    });
    await assert.rejects(
        laso.call("POST", "/withdraw-card-balance", { body: { amount: 10, destination_address: OTHER_WALLET } }),
        (e) => e.code === "TY_SERVICE_ROUTE" && e.charged === false,
    );
    assert.equal(fetchCalls, 0);
});

test("reloadable withdraw: happy path with --all sends USDC on Base directly to own wallet w_k", async () => {
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": { deposit_address: "0x000000000000000000000000000000000000dEaD", balance: 18.73, withdrawable: 18.73 },
        "GET /get-card-data": {
            cards: [{ card_id: "card_test_2479", last4: "2479", status: "open", balance: 18.73, spend_limit: 25, reusable: true }],
        },
        "POST /withdraw-card-balance": ({ body, idempotencyKey }) => {
            assert.deepEqual(body, { amount: 18.73, destination_address: WALLET });
            assert.ok(idempotencyKey);
            return {
                withdrawal_id: "wd_12345",
                status: "requested",
                destination: "address",
                destination_address: WALLET,
            };
        },
    });
    laso.address = WALLET;

    const out = await withdrawReloadableBalance({ laso, wallet: WALLET, all: true, cardId: "card_test_2479" });
    assert.equal(out.ok, true);
    assert.equal(out.withdrawalId, "wd_12345");
    assert.equal(out.status, "requested");
    assert.equal(out.amountUsd, 18.73);
    assert.equal(out.amountText, "18.73");
    assert.equal(out.feeUsd, 0);
    assert.equal(out.destination, "base_wallet");
    assert.equal(out.destinationAddress, WALLET);
    assert.equal(out.chain, "base");
    assert.equal(out.token, "USDC");
    assert.equal(out.card.cardId, "card_test_2479");
    assert.equal(out.card.last4, "2479");
    assert.ok(Array.isArray(out.next));
    assert.match(out.next[0], /reloadable balance/);
    assert.match(out.next[1], /bridge-in --chain base --amount 18730000/);
    assert.match(out.next[1], /claim --chain base --tx/);
});

test("reloadable withdraw: --amount and --to-laso-balance omit destination_address", async () => {
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": { balance: 25, withdrawable: 25 },
        "POST /withdraw-card-balance": ({ body }) => {
            assert.deepEqual(body, { amount: 10 });
            assert.equal("destination_address" in body, false);
            return { withdrawal_id: "wd_laso_1", status: "requested", destination: "laso_balance" };
        },
    });
    laso.address = WALLET;

    const out = await withdrawReloadableBalance({ laso, wallet: WALLET, amountText: "10.00", toLasoBalance: true });
    assert.equal(out.ok, true);
    assert.equal(out.destination, "laso_balance");
    assert.equal(out.amountUsd, 10);
    assert.match(out.next, /reloadable balance/);
});

test("reloadable withdraw: rejects mismatched wallet, below $2 minimum, exceeding withdrawable, and unlinked issuer", async () => {
    const lasoMismatch = fakeLaso({});
    lasoMismatch.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso: lasoMismatch, wallet: OTHER_WALLET, amountText: "10" }),
        (e) => e.code === "TY_SERVICE_ROUTE" && e.charged === false,
    );

    const lasoLow = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": { balance: 1.5, withdrawable: 1.5 },
    });
    lasoLow.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso: lasoLow, wallet: WALLET, all: true }),
        (e) => e.code === "WITHDRAW_BELOW_MINIMUM" && e.charged === false,
    );

    const lasoShort = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": { balance: 18.73, withdrawable: 12.0 },
    });
    lasoShort.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso: lasoShort, wallet: WALLET, amountText: "18.73" }),
        (e) => e.code === "INSUFFICIENT_WITHDRAWABLE_BALANCE" && e.charged === false,
    );

    const lasoUnlinked = fakeLaso({
        "GET /get-card-issuer-status": { status: "not_started" },
    });
    lasoUnlinked.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso: lasoUnlinked, wallet: WALLET, all: true }),
        (e) => e.code === "RELOADABLE_SETUP_REQUIRED" && e.charged === false,
    );
});

const depositDown = () => {
    throw new LasoError("LASO_UNAVAILABLE", "Laso returned HTTP 500", { final: false });
};
const CARD_2479 = { card_id: "card_test_2479", last4: "2479", status: "open", balance: 18.73, spend_limit: 25, reusable: true };

test("reloadable withdraw: explicit --amount proceeds to POST /withdraw-card-balance when deposit-address lookup fails", async () => {
    const posted = [];
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
        "POST /withdraw-card-balance": ({ body }) => {
            posted.push(body);
            return { withdrawal_id: "wd_fb_1", status: "requested", destination_address: WALLET };
        },
    });
    laso.address = WALLET;
    const out = await withdrawReloadableBalance({ laso, wallet: WALLET, amountText: "18.73" });
    assert.equal(out.ok, true);
    assert.equal(out.withdrawalId, "wd_fb_1");
    assert.equal(out.amountUsd, 18.73);
    assert.deepEqual(posted, [{ amount: 18.73, destination_address: WALLET }]);
    assert.deepEqual(out.cardIssuer, {});
    assert.equal(laso.calls.some((c) => c.path === "/get-card-data"), false);
});

test("reloadable withdraw: explicit --amount still enforces $2-$10,000 range and own-wallet invariant when deposit-address lookup fails", async () => {
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
    });
    laso.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso, wallet: WALLET, amountText: "1.00" }),
        (e) => e.code === "WITHDRAW_AMOUNT_RANGE",
    );
    await assert.rejects(
        withdrawReloadableBalance({ laso, wallet: OTHER_WALLET, amountText: "18.73" }),
        (e) => e.code === "TY_SERVICE_ROUTE",
    );
    assert.equal(laso.calls.some((c) => c.method === "POST"), false);
});

test("reloadable withdraw: --all --card falls back to the matched card balanceUsd when deposit-address lookup fails", async () => {
    const posted = [];
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
        "GET /get-card-data": { cards: [CARD_2479, { card_id: "card_other", last4: "1111", status: "open", balance: 5 }] },
        "POST /withdraw-card-balance": ({ body }) => {
            posted.push(body);
            return { withdrawal_id: "wd_fb_2", status: "requested", destination_address: WALLET };
        },
    });
    laso.address = WALLET;
    const out = await withdrawReloadableBalance({ laso, wallet: WALLET, all: true, cardId: "card_test_2479" });
    assert.equal(out.ok, true);
    assert.equal(out.amountUsd, 18.73);
    assert.equal(out.card.cardId, "card_test_2479");
    assert.deepEqual(posted, [{ amount: 18.73, destination_address: WALLET }]);
    assert.deepEqual(out.cardIssuer, { withdrawableUsd: 18.73 });
});

test("reloadable withdraw: --all without --card falls back to the single open card balanceUsd when deposit-address lookup fails", async () => {
    const posted = [];
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
        "GET /get-card-data": { cards: [CARD_2479, { card_id: "card_closed", last4: "0000", status: "closed", balance: 3 }] },
        "POST /withdraw-card-balance": ({ body }) => {
            posted.push(body);
            return { withdrawal_id: "wd_fb_3", status: "requested", destination_address: WALLET };
        },
    });
    laso.address = WALLET;
    const out = await withdrawReloadableBalance({ laso, wallet: WALLET, all: true });
    assert.equal(out.ok, true);
    assert.equal(out.amountUsd, 18.73);
    assert.equal(out.card.cardId, "card_test_2479");
    assert.deepEqual(posted, [{ amount: 18.73, destination_address: WALLET }]);
});

test("reloadable withdraw: --all without --card asks for --card or --amount when deposit-address lookup fails and several cards are open", async () => {
    const laso = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
        "GET /get-card-data": { cards: [CARD_2479, { card_id: "card_other", last4: "1111", status: "open", balance: 5 }] },
    });
    laso.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso, wallet: WALLET, all: true }),
        (e) => e.code === "WITHDRAW_CARD_REQUIRED" && /--card <id> or --amount <USD>/.test(e.message),
    );
    const lasoNone = fakeLaso({
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-deposit-address": depositDown,
        "GET /get-card-data": () => { throw new LasoError("LASO_UNAVAILABLE", "HTTP 500"); },
    });
    lasoNone.address = WALLET;
    await assert.rejects(
        withdrawReloadableBalance({ laso: lasoNone, wallet: WALLET, all: true }),
        (e) => e.code === "WITHDRAW_BALANCE_UNAVAILABLE" && /--card <id> or --amount <USD>/.test(e.message),
    );
    assert.equal(laso.calls.some((c) => c.method === "POST") || lasoNone.calls.some((c) => c.method === "POST"), false);
});

test("readReloadableBalance surfaces card_events withdrawals alongside withdrawableUsd and accountBalance", async () => {
    const laso = fakeLaso({
        "GET /get-account-balance": { balance_usd: 0 },
        "GET /get-kyc-status": { verified: true },
        "GET /get-card-issuer-status": { status: "linked" },
        "GET /get-card-issuer-identity": { shared: true, status: "approved" },
        "GET /get-card-deposit-address": { balance: 18.73, withdrawable: 18.73 },
        "GET /list-card-transactions": {
            top_ups: [],
            card_events: [
                { event_type: "withdrawal", withdrawal_id: "wd_1", amount: 18.73, destination_address: WALLET, created_at: 1700000000000 },
            ],
        },
        "GET /get-card-data": { cards: [] },
    });
    const base = { usdcBalance: async () => 18_730_000n };
    const out = await readReloadableBalance({ laso, base, wallet: WALLET });
    assert.equal(out.baseWalletUsdc, "18.73");
    assert.equal(out.cardIssuer.withdrawableUsd, 18.73);
    assert.equal(out.withdrawals.length, 1);
    assert.equal(out.withdrawals[0].withdrawalId, "wd_1");
    assert.equal(out.withdrawals[0].destinationAddress, WALLET);
});
