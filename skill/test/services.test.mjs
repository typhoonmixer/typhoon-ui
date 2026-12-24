// Real-world services (scripts/services.js, approvals.js, evm.js, limits.js, contacts.js): one wallet
// per service from the setup file's Laso seed, the routes each may use, the guardrails' services and
// the owner's approvals, pinned against the app (app/test/real-world.test.ts) and the Cairo
// contracts (contracts/src/tests/test_vectors.cairo).
//
//   node --test skill/test/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
// The skill's own pinned starknet.js (test/ has no packages of its own).
import { ec, num } from "../typhoon-agentic-wallet/node_modules/starknet/dist/index.mjs";
import { approvalFloorKey, approvalLink, approvalMessage, approvalSecret, approvalSlot, findApproval, intentHash, isProductLink } from "../typhoon-agentic-wallet/scripts/approvals.js";
import { TAGS } from "../typhoon-agentic-wallet/scripts/constants.js";
import { decryptProfile, encryptContactsWords, openContactsWords } from "../typhoon-agentic-wallet/scripts/contacts.js";
import { derivePublicKey, encryptGuardrailsWords, guardrailsCommitment, poseidon, sharedX } from "../typhoon-agentic-wallet/scripts/crypto.js";
import { evmAddressOf, lasoSeedOf, serviceWalletKey } from "../typhoon-agentic-wallet/scripts/evm.js";
import { decodeGuardrails, encodeGuardrails, findService } from "../typhoon-agentic-wallet/scripts/guardrails.js";
import { checkPayment, checkProtocolUse, paidBy } from "../typhoon-agentic-wallet/scripts/limits.js";
import { SERVICES, checkRoute, serviceById, serviceMode } from "../typhoon-agentic-wallet/scripts/services.js";
import { merchantMatches } from "../typhoon-agentic-wallet/scripts/shop.js";

test("each service's wallet is the app's: poseidon(LASO_WALLET, seed, kind), keccak of its key", () => {
    const seed = poseidon([TAGS.LASO_SEED, 0x1234n, 0x5678n]);
    assert.equal(lasoSeedOf(`0x${seed.toString(16)}`), seed);
    assert.equal(serviceWalletKey(seed, 4), poseidon([TAGS.LASO_WALLET, seed, 4n]));
    assert.equal(evmAddressOf(serviceWalletKey(seed, 1)), "0x610dB96c9bc1ac1EAD5DC54e353cdF198b869eBb");
    assert.equal(evmAddressOf(serviceWalletKey(seed, 4)), "0x18a952d2Cc5b96118e85e1fDf4299eb4dA7013dF");
    assert.equal(new Set(SERVICES.map((s) => evmAddressOf(serviceWalletKey(seed, s.kind)))).size, SERVICES.length);
    assert.throws(() => lasoSeedOf("0x0"), /out of range/);
    assert.throws(() => lasoSeedOf("seed"), /TYPHOON_LASO_SEED/);
});

test("a service's wallet uses only its routes: no withdrawal, transfer or another service's purchase", () => {
    const usa = serviceById("usa-card");
    const subs = serviceById("subscriptions");
    checkRoute(usa, "/get-card", { paid: true });
    checkRoute(usa, "/get-card-data");
    checkRoute(usa, "/auth");
    for (const path of ["/withdraw", "/agentWalletTransfer", "/fundAgentWallet", "/agentX402Pay", "/moveAgentWalletFunds", "/send-payment", "/fund-card-balance"])
        assert.throws(() => checkRoute(usa, path, { paid: true }), (e) => e.code === "TY_SERVICE_ROUTE" && e.charged === false);
    assert.throws(() => checkRoute(usa, "/withdraw"), /TY_SERVICE_ROUTE/);
    // A reloadable card's balance goes back to its own Laso balance only.
    checkRoute(subs, "/withdraw-card-balance", { body: { card_id: "c", amount: 5 } });
    assert.throws(() => checkRoute(subs, "/withdraw-card-balance", { body: { card_id: "c", amount: 5, destination_address: "0xabc" } }), /own Laso balance/);
    // Nor in the query, under any name of a destination.
    assert.throws(() => checkRoute(subs, "/withdraw-card-balance", { query: { card_id: "c", destination_address: "0xabc" } }), /own Laso balance/);
    assert.throws(() => checkRoute(subs, "/withdraw-card-balance", { body: { card_id: "c", recipient: "0xabc" } }), /own Laso balance/);
    // A free route of one service is not a purchase route.
    assert.throws(() => checkRoute(subs, "/list-card-transactions", { paid: true }), /TY_SERVICE_ROUTE/);
});

// contracts/src/tests/test_vectors.cairo's policy and constants.
const K = 0x7a017n;
const R = 0xe9e3e7a1n;
const SALT = 0x5a17n;
const vectorPolicy = {
    expiryBlock: 0n,
    windowBlocks: 1000n,
    maxTxsPerWindow: 3,
    allowWithdraw: false,
    enforceAllowlist: true,
    tokenRules: [{ token: 0x05dcn, maxPerTx: 150n, maxPerWindow: 300n }],
    recipients: [0x0b0bn],
    recipientMaxUsdcPerTx: [20_000_000n],
    protocols: [0x0ad4n],
    usdcMaxPerTx: 100_000_000n,
    usdcMaxPerWindow: 250_000_000n,
    realWorld: [{ kind: 4, wallet: 0xca4dn, maxUsdcPerPurchase: 50_000_000n, autoMaxUsdc: 0n }],
};

test("guardrails version 6 encrypt as the contracts do, and decode back", () => {
    const plaintext = encodeGuardrails(vectorPolicy);
    assert.equal(plaintext[0], 6n);
    const shared = sharedX(R, derivePublicKey(K));
    const ciphertext = encryptGuardrailsWords(plaintext, shared, SALT);
    assert.equal(poseidon(ciphertext), 0x00a053ec4a927569690c0e0c515e3b8226b1b047fc1a0a0cfa92fcc96a15199fn);
    assert.equal(guardrailsCommitment(shared, SALT, 0x0e1e1n, plaintext), 0x07ca8204746752f325d71a0fd5dcd5a8666e06c5d198e3757ed8152d419e5b70n);
    assert.deepEqual(decodeGuardrails(plaintext), vectorPolicy);
    assert.equal(findService(vectorPolicy, 0xca4dn).kind, 4);
    assert.equal(serviceMode(vectorPolicy.realWorld[0]), "ask");
});

test("approvals hash as the contracts do (purchase_approval_vectors), and the intent as the app does", () => {
    const wallet = 0xca4dn;
    assert.equal(approvalSecret(K), 0x07bb7ab518dc0f22f2bb0a385e3f224a86cd7d21907d173a06fce7de675f6abcn);
    assert.equal(approvalSlot(K, wallet, 2n), 0x051c354e6dd2d99a33ce62ae1c8d9f8a596e7211bf93509757e7c40e639d9efen);
    assert.equal(approvalFloorKey(K, wallet), 0x031b993df16676de8ba5f4c69aed8e9e60d751d59671d04b3369834656ab26d6n);
    assert.equal(approvalMessage({ chainId: "SN_SEPOLIA", registry: 0x0e1e1n, viewingKey: K, wallet, n: 2n, maxUsdc: 30_000_000n, expiresAt: 1_800_000_000n, intentHash: 0x1d3an }), 0x00a4a0af157bff128ac4b898211d047b3381fc4a5a26317379e0265553652ed2n);
    const intent = { kind: 1, maxUsdc: 25_400_000n, order: "ord_0123456789ab", what: "US prepaid card, $25", where: "Bookshop · 2 books", note: "the books you asked for" };
    assert.equal(intentHash(intent), 0x076c21d843e6d8731b702e62a9855a7a237bf784ca98a418a8dc06ba8c09c342n);
    const link = approvalLink("https://app.typhoon.example/", { vault: 0xabcn, intent });
    assert.match(link, /^https:\/\/app\.typhoon\.example\/#\/approve\?r=[A-Za-z0-9_-]+$/);
    const body = JSON.parse(Buffer.from(link.split("r=")[1], "base64url").toString("utf8"));
    assert.deepEqual(body, { v: "0xabc", k: 1, m: "25400000", o: "ord_0123456789ab", w: "US prepaid card, $25", p: "Bookshop · 2 books", n: "the books you asked for" });
});

test("the approval the derive takes: the first unused, unexpired, owner-signed one that covers the purchase", async () => {
    const ownerKey = 0x1234abcdn;
    const ownerPublicKey = BigInt(ec.starkCurve.getStarkKey(num.toHex(ownerKey)));
    const wallet = 0xca4dn;
    const common = { chainId: "SN_MAIN", registry: 0xe1e1n, viewingKey: K, wallet };
    const sign = (n, a) => {
        const sig = ec.starkCurve.sign(num.toHex(approvalMessage({ ...common, n, ...a })), num.toHex(ownerKey));
        return { ...a, signatureR: sig.r, signatureS: sig.s, used: false };
    };
    const mineHash = intentHash({ kind: 4, maxUsdc: 30_000_000n, order: "ord_000000000003", what: "Reloadable card top-up, $29" });
    const stored = new Map([
        [2n, { ...sign(2n, { maxUsdc: 10_000_000n, expiresAt: 2_000n, intentHash: 1n }) }], // too small
        [3n, { ...sign(3n, { maxUsdc: 50_000_000n, expiresAt: 500n, intentHash: 2n }) }], // expired
        [4n, { ...sign(4n, { maxUsdc: 50_000_000n, expiresAt: 2_000n, intentHash: 3n }), signatureS: 5n }], // not the owner's
        [5n, { ...sign(5n, { maxUsdc: 30_000_000n, expiresAt: 2_000n, intentHash: mineHash }) }],
    ]);
    const reader = {
        getApprovalFloor: async (key) => {
            assert.equal(key, approvalFloorKey(K, wallet));
            return 2n;
        },
        getPurchaseApproval: async (slot) => {
            for (const [n, a] of stored) if (approvalSlot(K, wallet, n) === slot) return a;
            return undefined;
        },
    };
    const found = await findApproval(reader, { ...common, value: 29_000_000n, now: 1_000n, intentHash: mineHash, ownerPublicKey });
    assert.equal(found.approvals.length, 4);
    assert.equal(found.usable.n, 5n);
    assert.equal(found.mine.n, 5n);
    assert.deepEqual(found.approvals.map((a) => a.signed), [true, true, false, true]);
    // Above every approval: none.
    assert.equal((await findApproval(reader, { ...common, value: 31_000_000n, now: 1_000n, ownerPublicKey })).usable, undefined);
});

test("a bridge to a service's wallet: on Base, within its max, above its auto limit only with an approval", () => {
    const USDC = 0x05dcn;
    const BRIDGE = 0x0ad4n;
    const policy = { ...vectorPolicy, tokenRules: [], realWorld: [{ kind: 4, wallet: 0xca4dn, maxUsdcPerPurchase: 50_000_000n, autoMaxUsdc: 20_000_000n }] };
    const prev = { lastBlock: 0n, txCount: 0, spent: [] };
    const pay = (amount, extra = {}) => ({
        outflows: [{ token: USDC, amount }],
        recipients: [],
        withdraws: false,
        bridgeOut: { adapter: BRIDGE, token: USDC, amount, maxFee: 10_000n, mintRecipient: 0xca4dn, destinationDomain: 6n },
        usdcValues: [{ token: USDC, amount }],
        ...extra,
    });
    // On its own up to $20: no approval, no withdrawal permission, no listing needed.
    checkPayment(policy, prev, 10n, pay(15_000_000n));
    assert.deepEqual(paidBy(pay(1n), policy), []);
    // Above: the owner's approval, covering it.
    assert.throws(() => checkPayment(policy, prev, 10n, pay(25_000_000n)), /TY_APPROVAL_REQUIRED/);
    checkPayment(policy, prev, 10n, pay(25_000_000n, { approval: { maxUsdc: 30_000_000n } }));
    assert.throws(() => checkPayment(policy, prev, 10n, pay(25_000_000n, { approval: { maxUsdc: 24_000_000n } })), /TY_APPROVAL_REQUIRED/);
    // Never above the max per purchase, approved or not.
    assert.throws(() => checkPayment(policy, prev, 10n, pay(60_000_000n, { approval: { maxUsdc: 90_000_000n } })), /TY_SERVICE_MAX_PER_PURCHASE/);
    // Base only.
    const elsewhere = pay(15_000_000n);
    elsewhere.bridgeOut.destinationDomain = 0n;
    assert.throws(() => checkPayment(policy, prev, 10n, elsewhere), /TY_SERVICE_WRONG_CHAIN/);
    // Anything else is a withdrawal (off here), and never wider than an EVM address.
    const other = pay(15_000_000n);
    other.bridgeOut.mintRecipient = 0xbeefn;
    assert.throws(() => checkPayment(policy, prev, 10n, other), /TY_WITHDRAW_NOT_ALLOWED/);
    other.bridgeOut.mintRecipient = 0xca4dn + (1n << 160n);
    assert.throws(() => checkPayment(policy, prev, 10n, other), /TY_EVM_RECIPIENT_TOO_WIDE/);
    // The release (the second transaction) is checked the same way.
    checkProtocolUse(policy, 10n, BRIDGE, { mintRecipient: 0xca4dn, destinationDomain: 6n });
    assert.throws(() => checkProtocolUse(policy, 10n, BRIDGE, { mintRecipient: 0xca4dn, destinationDomain: 0n }), /TY_SERVICE_WRONG_CHAIN/);
    assert.throws(() => checkProtocolUse(policy, 10n, BRIDGE, { mintRecipient: 0xbeefn, destinationDomain: 6n }), /TY_WITHDRAW_NOT_ALLOWED/);
});

test("the owner's shopping profile is read after the names; names alone still read", () => {
    const shared = 0x5eedn;
    const salt = 0x5a17n;
    const profile = { deliveryAddress: "Ana Souza\nRua das Flores 12, apto 3\nSão Paulo 01310-000, Brasil", email: "ana@example.com" };
    const words = encryptContactsWords([{ name: "Bob", address: 0xb0bn }], shared, salt, profile);
    const open = openContactsWords(words, shared, salt);
    assert.deepEqual(open.contacts, [{ name: "Bob", address: 0xb0bn }]);
    assert.deepEqual(open.profile, profile);
    assert.deepEqual(openContactsWords(encryptContactsWords([], shared, salt, {}), shared, salt), { contacts: [], profile: {} });
    assert.throws(() => encryptContactsWords([], shared, salt, { deliveryAddress: "x".repeat(600) }), /too long/);
    // Read with the vault's viewing key, as the agent does.
    const vk = 0x1234567n;
    const r = 0x777n;
    const encrypted = { ephemeralPubkey: derivePublicKey(r), salt };
    const sharedOfOwner = sharedX(r, derivePublicKey(vk));
    const stored = encryptContactsWords([], sharedOfOwner, salt, profile);
    assert.deepEqual(decryptProfile({ viewingKey: vk, encrypted, contacts: stored }), profile);
});

test("a subscription charge matches the merchant it was bought for, loosely", () => {
    assert.equal(merchantMatches("NETFLIX.COM", ["Netflix"]), true);
    assert.equal(merchantMatches("Spotify AB", ["spotify"]), true);
    assert.equal(merchantMatches("SOME CASINO", ["Netflix", "Spotify"]), false);
    assert.equal(merchantMatches(undefined, ["Netflix"]), false);
    assert.equal(merchantMatches("ab", ["ab"]), false);
});

test("the product's link is signed with the purchase, and only an https page is one", () => {
    const intent = { kind: 1, maxUsdc: 25_400_000n, order: "ord_0123456789ab", what: "US prepaid card, $25", where: "Bookshop · 2 books", note: "the books you asked for" };
    const linked = { ...intent, link: "https://bookshop.example/books/123" };
    // The app computes the same (app/test/real-world.test.ts).
    assert.equal(intentHash(linked), 0x05ce2e954a2579fd1336e978cd603926469a5e98e598af9db3bc986f7fe2e039n);
    assert.notEqual(intentHash(linked), intentHash(intent));
    // The product's photo is signed after the link (the app computes the same).
    const pictured = { ...linked, image: "https://cdn.bookshop.example/123.jpg" };
    assert.equal(intentHash(pictured), 0x0327a15f7422b79392215e7b5cac0d8dc4709cba3c5a575bec043d5d615c19c9n);
    const shown = JSON.parse(Buffer.from(approvalLink("https://app.example", { vault: 1n, intent: pictured }).split("r=")[1], "base64url").toString("utf8"));
    assert.equal(shown.i, "https://cdn.bookshop.example/123.jpg");
    // Where it is delivered is signed too, or that nothing is (the app computes the same).
    const shipped = { ...pictured, ship: "Ana Souza\nRua Augusta 1500, apto 42\nSão Paulo SP 01304-001\nBrazil" };
    assert.equal(intentHash(shipped), 0x0044e58bfb4e09d35c36face311e2af0feb5745c6cb7975e87ac3eb46b31037bn);
    assert.equal(intentHash({ ...pictured, digital: true }), 0x06bf956726698cd67004051e84e165ba3624f861bf95a00b694b50f47d331930n);
    const sent = JSON.parse(Buffer.from(approvalLink("https://app.example", { vault: 1n, intent: shipped }).split("r=")[1], "base64url").toString("utf8"));
    assert.equal(sent.s, shipped.ship);
    const body = JSON.parse(Buffer.from(approvalLink("https://app.example", { vault: 1n, intent: linked }).split("r=")[1], "base64url").toString("utf8"));
    assert.equal(body.u, "https://bookshop.example/books/123");
    for (const bad of ["javascript:alert(1)", "http://shop.example/x", "https://user:pw@shop.example/", "not a link", `https://shop.example/${"a".repeat(500)}`])
        assert.equal(isProductLink(bad), false, bad);
});
