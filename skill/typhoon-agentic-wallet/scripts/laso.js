// Laso Finance (https://laso.finance/agent): prepaid cards, gift cards and payouts, paid in USDC on
// Base with x402. Each real-world service's wallet (./evm.js, ./services.js) is its own Laso
// account: Laso signs it in with SIWX (a SIWE message the wallet signs, no sign-up, no API key), and
// every paid route is paid from it with an x402 v2 "exact" payment, an EIP-3009 authorization Laso
// submits. A wallet uses only its service's routes (`checkRoute`): anything else is refused before
// a request is sent. Traffic goes from the agent's machine straight to laso.finance: Typhoon's
// paymaster never sees an order or a card.
//
//   sign in    GET /auth            → 402 with a SIWX challenge (PAYMENT-REQUIRED header)
//              GET /auth + SIGN-IN-WITH-X: base64(JSON{ domain, address, uri, version, chainId,
//                                    type: eip191, nonce, issuedAt, …, signature })  → id_token
//   quote      GET /<route>?…        → 402 with the price in accepts[] (free, nothing is charged)
//   pay        GET /<route>?… + PAYMENT-SIGNATURE: base64(JSON{ x402Version: 2, resource, accepted,
//                                    payload: { authorization, signature }, extensions })
//
// The challenge and payload are the x402 reference client's (@x402/core, @x402/evm,
// @x402/extensions 2.34.0); skill/test/laso.test.mjs runs this against a stand-in for Laso.
// Laso's bearer tokens open the account's cards: they are kept in the agent's private config
// folder (mode 600) and never printed.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASE, checksumAddress, evmAddressOf, personalSign, randomNonce, signTransferWithAuthorization, siweMessage } from "./evm.js";
import { checkRoute } from "./services.js";
export const LASO = {
    URL: "https://laso.finance",
    HOST: "laso.finance",
    /** Where Laso is paid on Base (its x402 challenges, read 2026-12-19). A challenge naming another address is refused. */
    PAY_TO: "0x3291e96b3bff7ed56e3ca8364273c5b4654b2b37",
    /** The card types Laso's `card_type` takes. */
    CARD_TYPES: { usa: "Non-Reloadable U.S.", intl: "Non-Reloadable International", reloadable: "Reloadable", gift: "Gift Card" },
};
export class LasoError extends Error {
    constructor(code, message, extra = {}) {
        super(message);
        this.name = "LasoError";
        this.code = code;
        this.final = extra.final ?? false;
        this.status = extra.status;
        /** Whether the service wallet may have paid (false: Laso said nothing was charged). */
        this.charged = extra.charged;
    }
}
/**
 * The longest a payment authorization stays valid, whatever the challenge's `maxTimeoutSeconds`
 * says: an unanswered payment waits until it expires before it is tried again (orders.js), so a
 * challenge asking for hours or days cannot hold an order that long.
 */
export const MAX_PAYMENT_WINDOW_SECS = 600;
/** The authorization's validity, in seconds: the challenge's timeout, at most the cap above. */
export function paymentWindowSecs(requirement) {
    const asked = Number(requirement?.maxTimeoutSeconds);
    return Number.isSafeInteger(asked) && asked > 0 ? Math.min(asked, MAX_PAYMENT_WINDOW_SECS) : 300;
}
const b64json = (text) => JSON.parse(Buffer.from(text, "base64").toString("utf8"));
const toB64 = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64");
/** The x402 challenge of a 402 answer: the PAYMENT-REQUIRED header, else the JSON body. */
export function challengeOf(headers, body) {
    const header = headers.get("payment-required");
    if (header) {
        try {
            return b64json(header);
        }
        catch {
            /* fall back to the body */
        }
    }
    return body && typeof body === "object" && Array.isArray(body.accepts) ? body : undefined;
}
/** The Base USDC "exact" requirement of a challenge, checked: Laso's address, Base, USDC. */
export function baseRequirement(challenge) {
    const req = challenge?.accepts?.find((a) => a.scheme === "exact" && a.network === BASE.NETWORK);
    if (!req)
        throw new LasoError("LASO_NO_BASE_PAYMENT", "Laso offered no USDC-on-Base payment for this", { final: true });
    if (String(req.asset).toLowerCase() !== BASE.USDC.toLowerCase())
        throw new LasoError("LASO_UNEXPECTED_ASSET", `Laso asked for ${req.asset}, not USDC on Base`, { final: true });
    if (String(req.payTo).toLowerCase() !== LASO.PAY_TO)
        throw new LasoError("LASO_UNEXPECTED_PAYEE", `Laso asked to be paid at ${req.payTo}, not the address the skill knows (${LASO.PAY_TO}); nothing was paid. Update the skill.`, { final: true });
    if (!/^[0-9]+$/.test(String(req.amount)) || BigInt(req.amount) <= 0n)
        throw new LasoError("LASO_BAD_CHALLENGE", `Laso quoted "${req.amount}"`, { final: true });
    if (!req.extra?.name || !req.extra?.version)
        throw new LasoError("LASO_BAD_CHALLENGE", "Laso's challenge lacks USDC's EIP-712 domain", { final: true });
    return req;
}
/** Laso's error answer as a LasoError (what failed, and whether trying again can help). */
function errorOf(status, body, path) {
    const text = (body && (body.errorMessage || body.error || body.message)) || `HTTP ${status}`;
    const code = body?.code;
    if (status === 402 && body?.success === false)
        return new LasoError("LASO_PAYMENT_FAILED", `Laso could not settle the payment (${body.errorReason ?? "unknown"}: ${text}); nothing was charged`, { status, charged: false });
    if (status === 409 && /payment_already_used/.test(JSON.stringify(body ?? "")))
        return new LasoError("LASO_PAYMENT_ALREADY_USED", "Laso already used this payment", { status, final: true });
    if ((status === 422 || status === 503) && code === "card_unavailable")
        return new LasoError("LASO_CARD_UNAVAILABLE", `Laso has no card to issue right now (${text}); nothing was charged. Try again later.`, { status, charged: false });
    if (status === 403)
        return new LasoError("LASO_ACCOUNT_FROZEN", `Laso refused: ${body?.frozen_message ?? text}`, { status, final: true, charged: false });
    if (status === 401)
        return new LasoError("LASO_UNAUTHORIZED", `Laso refused the sign-in for ${path}: ${text}`, { status });
    if (status === 404)
        return new LasoError("LASO_NOT_FOUND", `${path}: ${text}`, { status, final: true, charged: false });
    if (status === 429)
        return new LasoError("LASO_RATE_LIMITED", `Laso is rate-limiting this (${text}); try again in ${body?.retry_after_seconds ?? 60} s`, { status });
    if (status >= 400 && status < 500)
        return new LasoError("LASO_REFUSED", `${path}: ${text}`, { status, final: true, charged: false });
    return new LasoError("LASO_UNAVAILABLE", `Laso answered HTTP ${status} for ${path}: ${text}`, { status });
}
async function bodyOf(res) {
    const text = await res.text();
    try {
        return text ? JSON.parse(text) : undefined;
    }
    catch {
        return { message: text.slice(0, 300) };
    }
}
/** A wallet's Laso sign-in, kept between commands in the agent's config folder (mode 600). */
export class LasoSessionFile {
    constructor(dir, address) {
        this.path = join(dir, address ? `laso-session-${String(address).toLowerCase()}.json` : "laso-session.json");
        this.dir = dir;
    }
    load() {
        try {
            return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : undefined;
        }
        catch {
            return undefined;
        }
    }
    save(session) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        writeFileSync(this.path, JSON.stringify(session), { mode: 0o600 });
        chmodSync(this.path, 0o600);
    }
}
/** One service wallet's Laso account (`service`: its entry in ./services.js, whose routes it may use). */
export class Laso {
    constructor({ privateKey, service, send = fetch, url = LASO.URL, session, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
        if (!service)
            throw new Error("a Laso account is bound to one real-world service");
        this.service = service;
        this.privateKey = privateKey;
        this.address = evmAddressOf(privateKey);
        this.send = send;
        this.url = url.replace(/\/$/, "");
        this.session = session;
        this.now = now;
        this.sleep = sleep;
    }
    href(path, query) {
        const u = new URL(this.url + path);
        for (const [k, v] of Object.entries(query ?? {}))
            if (v !== undefined && v !== null && v !== "")
                u.searchParams.set(k, String(v));
        return u.toString();
    }
    remember(auth) {
        if (!auth?.id_token)
            return;
        const cached = this.session?.load();
        const refresh = auth.refresh_token ?? (cached?.address === this.address ? cached.refreshToken : undefined);
        this.session?.save({
            address: this.address,
            idToken: auth.id_token,
            refreshToken: refresh,
            expiresAt: this.now() + Number(auth.expires_in ?? 3600) * 1000,
        });
    }
    /** Signs in with the service wallet (SIWX, free) and keeps the tokens. */
    async signIn() {
        const path = "/auth";
        checkRoute(this.service, path);
        const first = await this.send(this.href(path), { headers: { accept: "application/json" } });
        const body = await bodyOf(first);
        if (first.status !== 402)
            throw errorOf(first.status, body, path);
        const challenge = challengeOf(first.headers, body);
        const siwx = challenge?.extensions?.["sign-in-with-x"];
        const chain = siwx?.supportedChains?.find((c) => c.type === "eip191" && c.chainId === BASE.NETWORK);
        if (!siwx?.info || !chain)
            throw new LasoError("LASO_SIGN_IN_UNAVAILABLE", "Laso offered no wallet sign-in on Base", { final: true });
        const info = siwx.info;
        // Signed only for Laso itself (the x402 client's origin check).
        if (info.domain !== new URL(this.url).host || new URL(info.uri).origin !== new URL(this.url).origin) {
            throw new LasoError("LASO_SIGN_IN_UNAVAILABLE", `the sign-in challenge is for ${info.domain}, not ${new URL(this.url).host}`, { final: true });
        }
        const address = checksumAddress(this.address);
        const message = siweMessage(info, address, BASE.CHAIN_ID);
        const payload = {
            domain: info.domain,
            address,
            statement: info.statement,
            uri: info.uri,
            version: info.version,
            chainId: chain.chainId,
            type: chain.type,
            nonce: info.nonce,
            issuedAt: info.issuedAt,
            expirationTime: info.expirationTime,
            notBefore: info.notBefore,
            requestId: info.requestId,
            resources: info.resources,
            signatureScheme: info.signatureScheme,
            signature: personalSign(this.privateKey, message),
        };
        const res = await this.send(this.href(path), { headers: { accept: "application/json", "SIGN-IN-WITH-X": toB64(payload) } });
        const signedIn = await bodyOf(res);
        // Laso answers a sign-in it refuses with a new challenge and an empty body.
        if (res.status === 402)
            throw new LasoError("LASO_SIGN_IN_REFUSED", `Laso refused to sign in the ${this.service.name} wallet ${address}. Tell your human: Laso may have blocked this wallet; they can contact Laso support.`, { final: true, charged: false });
        if (res.status !== 200 || !signedIn?.auth?.id_token)
            throw errorOf(res.status, signedIn, path);
        if (signedIn.user_id && String(signedIn.user_id).toLowerCase() !== this.address.toLowerCase()) {
            throw new LasoError("LASO_SIGN_IN_UNAVAILABLE", `Laso signed in ${signedIn.user_id}, not the ${this.service.name} wallet`, { final: true });
        }
        this.remember(signedIn.auth);
        return signedIn.auth.id_token;
    }
    /** A valid id token: the kept one, refreshed, or a new sign-in. */
    async token(fresh = false) {
        const s = this.session?.load();
        if (!fresh && s?.address === this.address && s.idToken && s.expiresAt > this.now() + 60_000)
            return s.idToken;
        if (s?.address === this.address && s.refreshToken) {
            const res = await this.send(this.href("/auth"), {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json" },
                body: JSON.stringify({ grant_type: "refresh_token", refresh_token: s.refreshToken }),
            });
            const body = await bodyOf(res);
            if (res.ok && body?.id_token) {
                this.remember(body);
                return body.id_token;
            }
        }
        return this.signIn();
    }
    /** A signed-in request to a free route; signs in again once if the token was refused. */
    async call(method, path, { query, body, idempotencyKey } = {}) {
        checkRoute(this.service, path, { body, query, wallet: this.address });
        for (let attempt = 0;; attempt++) {
            const headers = { accept: "application/json", authorization: `Bearer ${await this.token(attempt > 0)}` };
            if (body !== undefined)
                headers["content-type"] = "application/json";
            if (idempotencyKey)
                headers["Idempotency-Key"] = idempotencyKey;
            const res = await this.send(this.href(path, query), { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
            const out = await bodyOf(res);
            if (res.ok)
                return out;
            if (res.status === 401 && attempt === 0)
                continue;
            if (res.status === 429 && attempt === 0) {
                const wait = Math.min(Number(res.headers.get("retry-after") ?? out?.retry_after_seconds ?? 5), 60);
                await this.sleep(wait * 1000);
                continue;
            }
            throw errorOf(res.status, out, path);
        }
    }
    /** What a paid route costs, from its unpaid 402 answer (free): the Base requirement, checked. */
    async quote(path, query) {
        checkRoute(this.service, path, { paid: true });
        const res = await this.send(this.href(path, query), { headers: { accept: "application/json" } });
        const body = await bodyOf(res);
        if (res.status !== 402)
            throw errorOf(res.status, body, path);
        const challenge = challengeOf(res.headers, body);
        if (!challenge)
            throw new LasoError("LASO_BAD_CHALLENGE", `${path} answered 402 without a price`, { final: true });
        return { challenge, requirement: baseRequirement(challenge) };
    }
    /**
     * The x402 payment for a quote: an EIP-3009 authorization of exactly the quoted amount to Laso,
     * valid for the challenge's timeout (at most `MAX_PAYMENT_WINDOW_SECS`). Returned before anything is sent, so the caller can keep its
     * nonce first: with it, `authorizationUsed` on Base says whether it was paid.
     */
    authorize({ challenge, requirement }) {
        const authorization = {
            from: checksumAddress(this.address),
            to: checksumAddress(requirement.payTo),
            value: String(requirement.amount),
            validAfter: "0",
            validBefore: String(Math.floor(this.now() / 1000) + paymentWindowSecs(requirement)),
            nonce: randomNonce(),
        };
        const signature = signTransferWithAuthorization(this.privateKey, { name: requirement.extra.name, version: requirement.extra.version, chainId: BASE.CHAIN_ID, verifyingContract: requirement.asset }, authorization);
        const payload = { x402Version: 2, payload: { authorization, signature }, extensions: challenge.extensions, resource: challenge.resource, accepted: requirement };
        return { authorization, header: toB64(payload) };
    }
    /** Sends a paid request with the payment; returns Laso's answer (its tokens kept, not returned). */
    async pay(path, query, payment) {
        checkRoute(this.service, path, { paid: true });
        const res = await this.send(this.href(path, query), { headers: { accept: "application/json", "PAYMENT-SIGNATURE": payment.header } });
        const body = await bodyOf(res);
        if (res.status !== 200 && res.status !== 202)
            throw errorOf(res.status, body, path);
        let settlement;
        const header = res.headers.get("payment-response");
        if (header) {
            try {
                settlement = b64json(header);
            }
            catch {
                /* informative only */
            }
        }
        if (body?.auth)
            this.remember(body.auth);
        const { auth: _auth, ...rest } = body ?? {};
        return { status: res.status, body: rest, baseTransaction: settlement?.transaction };
    }
}
