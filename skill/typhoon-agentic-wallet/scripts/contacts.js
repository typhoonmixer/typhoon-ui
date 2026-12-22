// Names for the recipients the owner lets the agent pay, so the owner can say "send 20 USDC to
// john". They are saved with the guardrails (`TyphoonRegistry.set_guardrails`' `contacts`, signed
// with them) and encrypted under the same ECDH secret, so only the owner and the agent read them.
// The guardrails derive never reads them: they only tell the agent which allowed address a name
// means, and a name resolves only to an address in the decrypted allowlist.
//
// After the names, the owner's shopping profile for real-world purchases (where to deliver, where
// receipts go), as (0, word) pairs: no recipient is 0, so a reader that knows only names skips
// them. The agent uses it at checkout and cannot change it (only the owner signs it).
//
//   stored  = [tag, c_0 … c_{2n−1}]                    n pairs (≤ 100 names + 16 profile words); []
//   p       = [a_0, m_0, a_1, m_1, …]                 address, name (UTF-8, ≤ 31 bytes, one felt)
//                                                     or 0, a profile word (JSON, cut between characters)
//   S, salt = the guardrails' (S = r·K for the owner, k·R for the agent)
//   c_j     = p_j + h('TYPHOON_CONTACTS_ENC:V1', S.x, salt, j)
//   tag     = h('TYPHOON_CONTACTS_CMT:V1', S.x, salt, 2n, p_0 … p_{2n−1})
import { num } from "starknet";
import { MAX_CONTACT_NAME_BYTES, MAX_PROFILE_WORDS, MAX_RECIPIENTS, TAGS } from "./constants.js";
import { felt, poseidon, sharedX } from "./crypto.js";
import { TyphoonError } from "./guardrails.js";
const big = (x) => BigInt(num.toHex(x));
const encoder = new TextEncoder();
/** The profile ({deliveryAddress?, email?}) as text words: whole characters, at most 31 bytes each. */
function profileWords(profile) {
    const body = {};
    if (profile.deliveryAddress?.trim())
        body.a = profile.deliveryAddress.trim();
    if (profile.email?.trim())
        body.e = profile.email.trim();
    if (!Object.keys(body).length)
        return [];
    const words = [];
    let word = 0n;
    let size = 0;
    for (const ch of JSON.stringify(body)) {
        const bytes = encoder.encode(ch);
        if (size + bytes.length > MAX_CONTACT_NAME_BYTES) {
            words.push(word);
            word = 0n;
            size = 0;
        }
        for (const b of bytes)
            word = (word << 8n) | BigInt(b);
        size += bytes.length;
    }
    if (size)
        words.push(word);
    if (words.length > MAX_PROFILE_WORDS)
        throw new TyphoonError("TY_CONTACT_NAME", `the delivery address and email are too long (at most about ${MAX_PROFILE_WORDS * 30} letters together)`);
    return words;
}
function profileOf(words) {
    if (!words.length)
        return {};
    try {
        const raw = JSON.parse(words.join(""));
        return {
            ...(typeof raw.a === "string" && raw.a ? { deliveryAddress: raw.a } : {}),
            ...(typeof raw.e === "string" && raw.e ? { email: raw.e } : {}),
        };
    }
    catch {
        throw new TyphoonError("TY_CONTACTS_CORRUPT", "the shopping profile is not readable");
    }
}
const mask = (shared, salt, j) => poseidon([TAGS.CONTACTS_ENC, shared, salt, BigInt(j)]);
const tagOf = (shared, salt, plain) => poseidon([TAGS.CONTACTS_COMMIT, shared, salt, BigInt(plain.length), ...plain]);
/** Names compare without case or surrounding spaces: "John" and " john " are one name. */
export const contactKey = (name) => name.trim().toLowerCase();
function encodeName(name) {
    const trimmed = name.trim();
    const bytes = new TextEncoder().encode(trimmed);
    if (bytes.length === 0)
        throw new TyphoonError("TY_CONTACT_NAME", "empty name");
    if (bytes.length > MAX_CONTACT_NAME_BYTES) {
        throw new TyphoonError("TY_CONTACT_NAME", `"${trimmed}" is over ${MAX_CONTACT_NAME_BYTES} bytes`);
    }
    let word = 0n;
    for (const b of bytes)
        word = (word << 8n) | BigInt(b);
    return word;
}
function decodeName(word) {
    if (word === 0n || word >= 1n << BigInt(8 * MAX_CONTACT_NAME_BYTES))
        return undefined;
    const bytes = [];
    for (let w = word; w > 0n; w >>= 8n)
        bytes.unshift(Number(w & 0xffn));
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
    }
    catch {
        return undefined;
    }
}
/**
 * Checks the names against the allowlist (`recipients`): each name is 1–31 bytes, used once, and
 * names an address the agent may pay. Returns them trimmed, in allowlist order.
 */
export function checkContacts(contacts, recipients) {
    if (contacts.length > MAX_RECIPIENTS)
        throw new TyphoonError("TY_CONTACTS_BAD_LEN");
    const allowed = new Set(recipients);
    const names = new Set();
    const addresses = new Set();
    for (const c of contacts) {
        encodeName(c.name);
        if (!allowed.has(c.address)) {
            throw new TyphoonError("TY_CONTACT_NAME", `"${c.name.trim()}" is not an address the agent may pay`);
        }
        if (names.has(contactKey(c.name)))
            throw new TyphoonError("TY_CONTACT_NAME", `"${c.name.trim()}" is used twice`);
        if (addresses.has(c.address))
            throw new TyphoonError("TY_CONTACT_NAME", `two names for ${num.toHex(c.address)}`);
        names.add(contactKey(c.name));
        addresses.add(c.address);
    }
    const order = new Map(recipients.map((r, i) => [r, i]));
    return contacts
        .map((c) => ({ name: c.name.trim(), address: c.address }))
        .sort((a, b) => (order.get(a.address) ?? 0) - (order.get(b.address) ?? 0));
}
/**
 * The names, then the shopping profile, encrypted under the guardrails' secret `shared` (S.x) and
 * `salt`. [] for none.
 */
export function encryptContactsWords(contacts, shared, salt, profile = {}) {
    const plain = [...contacts.flatMap((c) => [c.address, encodeName(c.name)]), ...profileWords(profile).flatMap((w) => [0n, w])];
    if (plain.length === 0)
        return [];
    return [tagOf(shared, salt, plain), ...plain.map((p, j) => felt(p + mask(shared, salt, j)))];
}
/** `encryptContactsWords`' inverse: the names and the profile; `TY_CONTACTS_CORRUPT` when the tag does not match. */
export function openContactsWords(stored, shared, salt) {
    if (stored.length === 0)
        return { contacts: [], profile: {} };
    const [tag, ...cipher] = stored;
    if (cipher.length % 2 !== 0)
        throw new TyphoonError("TY_CONTACTS_CORRUPT", "odd length");
    const plain = cipher.map((c, j) => felt(c - mask(shared, salt, j)));
    if (tagOf(shared, salt, plain) !== tag)
        throw new TyphoonError("TY_CONTACTS_CORRUPT");
    const contacts = [];
    const words = [];
    for (let i = 0; i < plain.length; i += 2) {
        const name = decodeName(plain[i + 1]);
        if (name === undefined)
            throw new TyphoonError("TY_CONTACTS_CORRUPT", "not a name");
        if (plain[i] === 0n)
            words.push(name);
        else
            contacts.push({ address: plain[i], name });
    }
    return { contacts, profile: profileOf(words) };
}
/** The names alone (`openContactsWords`). */
export function decryptContactsWords(stored, shared, salt) {
    return openContactsWords(stored, shared, salt).contacts;
}
/**
 * The recipient names saved with `encrypted`, read with the vault's viewing key (the agent's side,
 * or the owner's, who derives the same key). Only names of addresses in `recipients` are kept,
 * when given: a name never points outside the allowlist.
 */
export function decryptContacts(p) {
    let shared;
    try {
        shared = sharedX(big(p.viewingKey), p.encrypted.ephemeralPubkey);
    }
    catch {
        throw new TyphoonError("TY_CONTACTS_CORRUPT", "R is not on the curve");
    }
    const all = decryptContactsWords(p.contacts, shared, p.encrypted.salt);
    if (!p.recipients)
        return all;
    const allowed = new Set(p.recipients);
    return all.filter((c) => allowed.has(c.address));
}
/** The owner's shopping profile saved with `encrypted`, read with the vault's viewing key. */
export function decryptProfile(p) {
    let shared;
    try {
        shared = sharedX(big(p.viewingKey), p.encrypted.ephemeralPubkey);
    }
    catch {
        throw new TyphoonError("TY_CONTACTS_CORRUPT", "R is not on the curve");
    }
    return openContactsWords(p.contacts, shared, p.encrypted.salt).profile;
}
/**
 * The one address `to` means: a hex address as is, otherwise the contact whose name matches
 * (case and surrounding spaces ignored; else the only name that starts with it).
 * `TY_UNKNOWN_RECIPIENT` / `TY_AMBIGUOUS_RECIPIENT` otherwise.
 */
export function resolveRecipient(to, contacts) {
    const t = to.trim();
    if (/^0x[0-9a-fA-F]+$/.test(t)) {
        const address = BigInt(t);
        return { address, name: contacts.find((c) => c.address === address)?.name };
    }
    const key = contactKey(t);
    if (key === "")
        throw new TyphoonError("TY_UNKNOWN_RECIPIENT", "no name given");
    const exact = contacts.filter((c) => contactKey(c.name) === key);
    if (exact.length === 1)
        return exact[0];
    const starts = exact.length > 1 ? exact : contacts.filter((c) => contactKey(c.name).startsWith(key));
    if (starts.length === 1)
        return starts[0];
    const known = contacts.map((c) => c.name).join(", ") || "none saved";
    if (starts.length === 0)
        throw new TyphoonError("TY_UNKNOWN_RECIPIENT", `"${t}" (names: ${known})`);
    throw new TyphoonError("TY_AMBIGUOUS_RECIPIENT", `"${t}" matches ${starts.map((c) => c.name).join(", ")}`);
}
