import { randomUUID } from "node:crypto";
// Keeps the agent's secrets out of what its command prints. An AI agent reads that output into its
// context (and its provider's logs), so a key must never appear there, even inside an error a
// dependency raised: an RPC error that echoes a request, a prover log, a parse error that quotes
// a malformed key. Every secret is removed in every form it could take.
/** Below this length a "secret" is not one (a real key is ~250 bits): never redact it. */
const MIN_SECRET_LENGTH = 8;
/**
 * Every form `values` could take in a message, longest first: as configured, and, when it is a
 * number, as bare hex, hex padded to 64 digits (felt form), and decimal. A `0x` prefix needs no
 * form of its own: the bare hex is redacted inside it. A number with fewer than 8 significant hex
 * digits is no key, and gets no form at all: its padded form, mostly zeros, would otherwise
 * swallow every small felt printed in that form.
 */
export function secretForms(values) {
    const forms = new Set();
    for (const raw of values) {
        const value = raw?.trim() ?? "";
        if (!value)
            continue;
        let n;
        try {
            n = BigInt(value);
        }
        catch {
            n = undefined;
        }
        if (n === undefined || n < 0n) {
            // Not a number (a malformed key): removed as it was written.
            if (value.length >= MIN_SECRET_LENGTH)
                forms.add(value);
            continue;
        }
        const hex = n.toString(16);
        if (hex.length < MIN_SECRET_LENGTH)
            continue;
        for (const form of [value, hex, hex.padStart(64, "0"), n.toString(10)])
            forms.add(form);
    }
    return [...forms].sort((a, b) => b.length - a.length);
}
/**
 * The parts of service URLs that can be credentials, for `redact`: in each URL's user info, path,
 * query and fragment (never its host), every run of `[A-Za-z0-9_-]` at least 16 characters long
 * with a digit in it. That is how node providers put an API key in a URL (a 32-digit hex key, a
 * UUID, a token as a path segment or a query value), while path words like `starknet-sepolia`
 * or `v0_10` stay. An error that quotes the URL keeps its host, so it still says which service
 * failed.
 */
export function urlSecretForms(urls) {
    const forms = new Set();
    for (const raw of urls) {
        const url = raw?.trim() ?? "";
        if (!url)
            continue;
        const scheme = url.indexOf("://");
        const authorityStart = scheme < 0 ? 0 : scheme + 3;
        const rest = url.slice(authorityStart);
        const authorityEnd = rest.search(/[/?#]/);
        const authority = authorityEnd < 0 ? rest : rest.slice(0, authorityEnd);
        const userInfo = authority.includes("@") ? authority.slice(0, authority.lastIndexOf("@")) : "";
        const afterHost = authorityEnd < 0 ? "" : rest.slice(authorityEnd);
        for (const part of [userInfo, afterHost]) {
            for (const [token] of part.matchAll(/[A-Za-z0-9_-]{16,}/g))
                if (/[0-9]/.test(token))
                    forms.add(token);
        }
    }
    return [...forms].sort((a, b) => b.length - a.length);
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** `text` with every form in `forms` replaced by `[redacted]`, ignoring case. */
export function redact(text, forms) {
    let out = text;
    for (const form of forms)
        out = out.replace(new RegExp(escape(form), "gi"), "[redacted]");
    return out;
}
// ------------------------------------------------------------------------------------------------
// Card data (Laso). A card's number, CVV and a gift card's codes reach the agent only through the
// commands made to show them (`card show`, `giftcard show`), for one checkout. Everywhere else they
// are removed: from the fields Laso names them in, and, in what a Laso command prints, from any
// number that passes the Luhn check a card number does. Laso's bearer tokens (JWTs) are removed
// from everything, always.
/** Fields that hold card data in Laso's answers. */
export const CARD_FIELDS = new Set(["card_number", "cvv", "pin_code", "redemption_code", "redemption_url", "cardNumber", "pinCode", "redemptionCode", "redemptionUrl"]);
/** `value` with every card-data field replaced (objects and arrays, at any depth). */
export function withoutCardData(value) {
    if (Array.isArray(value))
        return value.map(withoutCardData);
    if (value && typeof value === "object" && typeof value !== "bigint") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, CARD_FIELDS.has(k) && v !== null && v !== undefined ? "[hidden: card data]" : withoutCardData(v)]));
    }
    return value;
}
/** The Luhn check card numbers pass. */
export function luhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2 === 1) {
            d *= 2;
            if (d > 9)
                d -= 9;
        }
        sum += d;
    }
    return digits.length >= 13 && sum % 10 === 0;
}
/** Card numbers (13 to 19 digits, maybe grouped by spaces or dashes, Luhn-valid) in text, removed. */
export function redactCardNumbers(text) {
    return text.replace(/(?<![0-9])[2-6](?:[ -]?[0-9]){12,18}(?![0-9])/g, (m) => (luhn(m.replace(/[ -]/g, "")) ? "[card number]" : m));
}
const JWT = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
/**
 * The hosts whose human-only links (KYC, card-issuer identity verification, account links) carry a
 * token the human must open: `laso.finance`, `agentcard.sh` and their subdomains.
 */
const HUMAN_LINK_HOST = /^(?:[a-z0-9-]+\.)*(?:laso\.finance|agentcard\.sh)$/;
/**
 * Whether `candidate` (an `https://…` run of text) is a link a human opens on Laso's own hosts:
 * parsed as a URL, it must be HTTPS, carry no user info (`https://laso.finance@another.example/`),
 * and its host must be exactly `laso.finance` / `agentcard.sh` or a subdomain of one.
 */
export function isHumanLink(candidate) {
    let url;
    try {
        url = new URL(candidate);
    }
    catch {
        return false;
    }
    if (url.protocol !== "https:" || url.username || url.password)
        return false;
    return HUMAN_LINK_HOST.test(url.hostname.replace(/\.$/, ""));
}
/**
 * Bearer tokens (JWTs: three base64url parts, the first `eyJ`) in text, removed, except a JWT that
 * is part of a human-only HTTPS link on Laso's hosts (`isHumanLink`), such as the
 * `https://api.agentcard.sh/kyc/verify?token=eyJ…` link the human opens to finish verification.
 */
export function redactTokens(text) {
    // Each `https://` URL in the text (up to whitespace, a quote, or a bracket) is checked whole:
    // a Laso host named inside another URL's path, query or fragment is part of that URL.
    const keep = [];
    // A fresh value per call, so text that happens to contain a marker-like run is never rewritten.
    const mark = randomUUID();
    const shielded = text.replace(/https:\/\/[^\s"'<>`]*/gi, (candidate) => {
        // Sentence punctuation right after a link is not part of it.
        const trail = /[.,;:!?\)\]}]*$/.exec(candidate)[0];
        const link = candidate.slice(0, candidate.length - trail.length);
        JWT.lastIndex = 0;
        if (!isHumanLink(link) || !JWT.test(link))
            return candidate;
        return link.replace(JWT, (jwt) => {
            keep.push(jwt);
            return `${mark}:${keep.length - 1}:${mark}`;
        }) + trail;
    });
    return shielded.replace(JWT, "[redacted token]").replaceAll(new RegExp(`${mark}:(\\d+):${mark}`, "g"), (m, i) => keep[Number(i)] ?? m);
}
