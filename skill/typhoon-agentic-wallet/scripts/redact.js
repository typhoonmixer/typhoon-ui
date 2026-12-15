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
