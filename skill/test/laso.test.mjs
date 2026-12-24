// The Laso client (scripts/laso.js) against a stand-in for laso.finance that answers like the real
// one did on 2026-12-19 (x402 v2 challenges in PAYMENT-REQUIRED, SIWX sign-in): the sign-in it
// sends, the payment header, and how refusals map to codes.
//
//   node --test skill/test/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { BASE, checksumAddress, evmAddressOf, personalSign, signTransferWithAuthorization, siweMessage } from "../typhoon-agentic-wallet/scripts/evm.js";
import { LASO, Laso, LasoError, MAX_PAYMENT_WINDOW_SECS, baseRequirement, paymentWindowSecs } from "../typhoon-agentic-wallet/scripts/laso.js";
import { serviceByKind } from "../typhoon-agentic-wallet/scripts/services.js";

const USA = serviceByKind(1);

const KEY = 0xc0ffeen;
const ADDRESS = evmAddressOf(KEY);
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64");
const unb64 = (s) => JSON.parse(Buffer.from(s, "base64").toString("utf8"));

const requirement = (amount, payTo = LASO.PAY_TO) => ({
    scheme: "exact",
    network: "eip155:8453",
    amount: String(amount),
    asset: BASE.USDC,
    payTo,
    maxTimeoutSeconds: 300,
    extra: { name: "USD Coin", version: "2" },
});
const solana = { scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", amount: "5000000", asset: "EPjF", payTo: "3MZV", maxTimeoutSeconds: 300, extra: { feePayer: "BENr" } };
const SIWX = {
    info: {
        domain: "laso.finance",
        uri: "https://laso.finance/auth",
        version: "1",
        nonce: "8611a78a2a61d5ce1f2e4982aafcea6e",
        issuedAt: "2026-12-19T21:46:39.959Z",
        resources: ["https://laso.finance/auth"],
        expirationTime: "2026-12-19T21:51:39.959Z",
        statement: "Sign in to Laso Finance",
    },
    supportedChains: [
        { chainId: "eip155:8453", type: "eip191" },
        { chainId: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", type: "ed25519" },
    ],
};
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const challenge = (url, accepts, extensions = {}) => {
    const c = { x402Version: 2, error: "Payment required", resource: { url, description: "test" }, accepts, extensions };
    return json(402, c, { "payment-required": b64(c) });
};

/** A stand-in for laso.finance: `routes[path](request)` answers; every request is recorded. */
function stand(routes) {
    const calls = [];
    const send = async (url, init = {}) => {
        const u = new URL(url);
        const request = { url: u, method: init.method ?? "GET", headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])), body: init.body ? JSON.parse(init.body) : undefined };
        calls.push(request);
        const route = routes[`${request.method} ${u.pathname}`];
        if (!route) throw new Error(`unexpected ${request.method} ${u.pathname}`);
        return route(request);
    };
    return { calls, send };
}
const memory = () => {
    let saved;
    return { load: () => saved, save: (s) => (saved = s) };
};

test("signs in with SIWX: the SIWE message for the service wallet, on Base, signed with EIP-191", async () => {
    const { calls, send } = stand({
        "GET /auth": (r) => (r.headers["sign-in-with-x"] ? json(200, { auth: { id_token: "id1", refresh_token: "rt1", expires_in: "3600" }, user_id: ADDRESS.toLowerCase(), callable_base_url: LASO.URL }) : challenge("https://laso.finance/auth", [requirement(1000), solana], { "sign-in-with-x": SIWX })),
    });
    const session = memory();
    const laso = new Laso({ privateKey: KEY, service: USA, send, session, now: () => Date.parse("2026-12-19T21:47:00Z") });
    assert.equal(await laso.token(), "id1");
    const header = unb64(calls[1].headers["sign-in-with-x"]);
    assert.equal(header.address, checksumAddress(ADDRESS));
    assert.equal(header.chainId, "eip155:8453");
    assert.equal(header.type, "eip191");
    assert.equal(header.nonce, SIWX.info.nonce);
    assert.equal(header.signature, personalSign(KEY, siweMessage(SIWX.info, checksumAddress(ADDRESS), 8453)));
    assert.equal(session.load().refreshToken, "rt1");
    // Kept: the next call needs no sign-in.
    assert.equal(await laso.token(), "id1");
    assert.equal(calls.length, 2);
});

test("refuses a sign-in challenge for another site", async () => {
    const { send } = stand({ "GET /auth": () => challenge("https://evil.example/auth", [requirement(1000)], { "sign-in-with-x": { ...SIWX, info: { ...SIWX.info, domain: "evil.example", uri: "https://evil.example/auth" } } }) });
    await assert.rejects(new Laso({ privateKey: KEY, service: USA, send }).signIn(), (e) => e instanceof LasoError && e.code === "LASO_SIGN_IN_UNAVAILABLE");
});

test("a paid route: free quote, then an EIP-3009 authorization of exactly the price to Laso", async () => {
    const url = "https://laso.finance/get-card?amount=25&format=json&wait=true";
    const { calls, send } = stand({
        "GET /get-card": (r) =>
            r.headers["payment-signature"]
                ? json(200, { auth: { id_token: "id2", refresh_token: "rt2", expires_in: "3600" }, user_id: ADDRESS.toLowerCase(), card: { card_id: "card_1", usd_amount: 25, status: "ready", card_details: { card_number: "4111111111111111", cvv: "123" } } }, { "payment-response": b64({ success: true, transaction: "0xbase", network: "eip155:8453" }) })
                : challenge(url, [requirement(25_000_000n), solana], { bazaar: { info: {} } }),
    });
    const laso = new Laso({ privateKey: KEY, service: USA, send, session: memory(), now: () => 1_797_000_000_000 });
    const q = await laso.quote("/get-card", { amount: "25", format: "json", wait: "true" });
    assert.equal(q.requirement.amount, "25000000");
    const payment = laso.authorize(q);
    const answer = await laso.pay("/get-card", { amount: "25", format: "json", wait: "true" }, payment);
    const sent = unb64(calls[1].headers["payment-signature"]);
    assert.equal(sent.x402Version, 2);
    assert.deepEqual(sent.accepted, q.requirement);
    assert.deepEqual(sent.resource, q.challenge.resource);
    assert.deepEqual(sent.extensions, { bazaar: { info: {} } });
    const a = sent.payload.authorization;
    assert.equal(a.from, checksumAddress(ADDRESS));
    assert.equal(a.to, checksumAddress(LASO.PAY_TO));
    assert.equal(a.value, "25000000");
    assert.equal(a.validAfter, "0");
    assert.equal(a.validBefore, String(1_797_000_000 + 300));
    assert.match(a.nonce, /^0x[0-9a-f]{64}$/);
    assert.equal(sent.payload.signature, signTransferWithAuthorization(KEY, { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: BASE.USDC }, a));
    // Laso's tokens are kept, never returned.
    assert.equal(answer.body.auth, undefined);
    assert.equal(answer.baseTransaction, "0xbase");
    assert.equal(answer.body.card.card_id, "card_1");
});

test("refuses a challenge that pays anyone but Laso, or not USDC on Base", () => {
    const c = (accepts) => ({ x402Version: 2, accepts });
    assert.throws(() => baseRequirement(c([requirement(5, "0x000000000000000000000000000000000000dead")])), (e) => e.code === "LASO_UNEXPECTED_PAYEE");
    assert.throws(() => baseRequirement(c([{ ...requirement(5), asset: "0x0000000000000000000000000000000000000001" }])), (e) => e.code === "LASO_UNEXPECTED_ASSET");
    assert.throws(() => baseRequirement(c([solana])), (e) => e.code === "LASO_NO_BASE_PAYMENT");
});

test("a settlement failure says nothing was charged; card_unavailable too", async () => {
    let answer = json(402, { success: false, errorReason: "insufficient_funds", errorMessage: "balance too low" });
    const { send } = stand({ "GET /get-card": (r) => (r.headers["payment-signature"] ? answer : challenge("https://laso.finance/get-card?amount=5", [requirement(5_000_000)])) });
    const laso = new Laso({ privateKey: KEY, service: USA, send, session: memory() });
    const q = await laso.quote("/get-card", { amount: "5" });
    await assert.rejects(laso.pay("/get-card", { amount: "5" }, laso.authorize(q)), (e) => e.code === "LASO_PAYMENT_FAILED" && e.charged === false);
    answer = json(503, { error: "No cards available", code: "card_unavailable" });
    await assert.rejects(laso.pay("/get-card", { amount: "5" }, laso.authorize(q)), (e) => e.code === "LASO_CARD_UNAVAILABLE" && e.charged === false);
    answer = json(409, { error: "payment_already_used" });
    await assert.rejects(laso.pay("/get-card", { amount: "5" }, laso.authorize(q)), (e) => e.code === "LASO_PAYMENT_ALREADY_USED" && e.final === true);
});

test("a refused token: refreshes, else signs in again, once", async () => {
    let n = 0;
    const { calls, send } = stand({
        "GET /auth": (r) => (r.headers["sign-in-with-x"] ? json(200, { auth: { id_token: `fresh${++n}`, refresh_token: "rt", expires_in: "3600" }, user_id: ADDRESS.toLowerCase() }) : challenge("https://laso.finance/auth", [requirement(1000)], { "sign-in-with-x": SIWX })),
        "POST /auth": () => json(401, { error: "expired" }),
        "GET /search-merchants": (r) => (r.headers.authorization === "Bearer stale" ? json(401, { error: "token expired" }) : json(200, { merchants: [{ name: "Shop", status: "accepted" }] })),
    });
    const session = memory();
    session.save({ address: ADDRESS, idToken: "stale", refreshToken: "old", expiresAt: Date.now() + 3_600_000 });
    const laso = new Laso({ privateKey: KEY, service: USA, send, session });
    const found = await laso.call("GET", "/search-merchants", { query: { q: "shop" } });
    assert.equal(found.merchants[0].status, "accepted");
    assert.deepEqual(calls.map((c) => `${c.method} ${c.url.pathname}`), ["GET /search-merchants", "POST /auth", "GET /auth", "GET /auth", "GET /search-merchants"]);
    assert.equal(calls.at(-1).headers.authorization, "Bearer fresh1");
});

test("a payment authorization is valid ten minutes at most, whatever the challenge asks", () => {
    assert.equal(paymentWindowSecs({ maxTimeoutSeconds: 300 }), 300);
    assert.equal(paymentWindowSecs({ maxTimeoutSeconds: 86_400 }), MAX_PAYMENT_WINDOW_SECS);
    assert.equal(paymentWindowSecs({ maxTimeoutSeconds: 1e30 }), 300);
    for (const odd of [undefined, 0, -5, "soon", 2.5])
        assert.equal(paymentWindowSecs({ maxTimeoutSeconds: odd }), 300);
    const laso = new Laso({ privateKey: KEY, service: USA, send: async () => { throw new Error("nothing is sent"); }, session: memory(), now: () => 1_797_000_000_000 });
    const q = { challenge: { resource: {}, extensions: {} }, requirement: { ...requirement(25_000_000n), maxTimeoutSeconds: 7 * 86_400 } };
    assert.equal(laso.authorize(q).authorization.validBefore, String(1_797_000_000 + MAX_PAYMENT_WINDOW_SECS));
});
