// The owner's approval of one real-world purchase (contracts/src/registry.cairo, `approve_purchase`;
// app/src/lib/typhoon/core/approvals.ts is the owner's side).
//
// A service the owner set to "ask me every time" (or "on its own up to $X", above X) lets the agent
// bridge USDC to its wallet only with the owner's approval of that purchase. The agent sends the
// owner a link (`approvalLink`); the owner's browser shows the purchase, signs it with the vault's
// owner key and stores it on the registry. The agent waits until it is there (`findApproval`), then
// bridges: the guardrails derive takes the first approval that may still be used, inside the
// proof, and the settle marks it used.
//
//   slot_n   = h('TYPHOON_APPROVAL_SLOT:V1', k, wallet, n)
//   floor    = h('TYPHOON_APPROVAL_FLOOR:V1', k, wallet)
//   secret   = h('TYPHOON_APPROVAL_SECRET:V1', k)
//   message  = owner_action_hash(chain, registry, 'approve_purchase', n,
//                                [secret, wallet, max_usdc, expires_at, intent_hash])
//   intent   = h('TYPHOON_PURCHASE_INTENT:V1', kind, max_usdc, len, words(order, what, where, note[, link[, image]]))
//              with a delivery: words(order, what, where, note, link, image, ship, digital)
import { ec, num } from "starknet";
import { ownerActionHash } from "./auth.js";
import { MAX_APPROVAL_READS, MAX_APPROVAL_SCAN, OWNER_ACTIONS, TAGS } from "./constants.js";
import { poseidon } from "./crypto.js";
export const approvalSecret = (viewingKey) => poseidon([TAGS.APPROVAL_SECRET, viewingKey]);
export const approvalSlot = (viewingKey, wallet, n) => poseidon([TAGS.APPROVAL_SLOT, viewingKey, wallet, n]);
export const approvalFloorKey = (viewingKey, wallet) => poseidon([TAGS.APPROVAL_FLOOR, viewingKey, wallet]);
/** What the owner key signs for approval `n` of a purchase through `wallet` (`approval_message`). */
export function approvalMessage(p) {
    return ownerActionHash({
        chainId: p.chainId,
        target: p.registry,
        action: OWNER_ACTIONS.APPROVE_PURCHASE,
        nonce: p.n,
        params: [approvalSecret(p.viewingKey), p.wallet, p.maxUsdc, p.expiresAt, p.intentHash],
    });
}
/** Bytes, 31 to a felt (big-endian), after their count. */
function textWords(text) {
    const bytes = new TextEncoder().encode(text);
    const out = [BigInt(bytes.length)];
    for (let i = 0; i < bytes.length; i += 31) {
        let w = 0n;
        for (const b of bytes.slice(i, i + 31))
            w = (w << 8n) | BigInt(b);
        out.push(w);
    }
    return out;
}
/** The purchase as one felt: the approval's `intent_hash`. */
export function intentHash(intent) {
    // The link, the photo and where it is delivered are signed too; an intent without them hashes
    // as before they existed (a delivery always makes 8 fields, so the forms cannot collide).
    const text = JSON.stringify(intent.ship !== undefined || intent.digital
        ? [intent.order, intent.what, intent.where ?? "", intent.note ?? "", intent.link ?? "", intent.image ?? "", intent.ship ?? "", intent.digital ? 1 : 0]
        : [intent.order, intent.what, intent.where ?? "", intent.note ?? "", ...(intent.link ? [intent.link, ...(intent.image ? [intent.image] : [])] : [])]);
    return poseidon([TAGS.PURCHASE_INTENT, BigInt(intent.kind), intent.maxUsdc, ...textWords(text)]);
}
const MAX_TEXT = 200;
/** A product page: an https address of at most 500 characters, nothing else. */
export function isProductLink(link) {
    if (typeof link !== "string" || link.length > 500)
        return false;
    try {
        const u = new URL(link);
        return u.protocol === "https:" && Boolean(u.hostname) && !u.username && !u.password;
    }
    catch {
        return false;
    }
}
/** Cuts a text to what the app accepts in a link. */
export const shortText = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);
/** The link the agent sends the owner: the app's approval page with the purchase in the fragment. */
export function approvalLink(appUrl, request) {
    const i = request.intent;
    const body = { v: num.toHex(request.vault), k: i.kind, m: i.maxUsdc.toString(), o: i.order, w: i.what, ...(i.where ? { p: i.where } : {}), ...(i.note ? { n: i.note } : {}), ...(i.link ? { u: i.link } : {}), ...(i.link && i.image ? { i: i.image } : {}), ...(i.ship ? { s: i.ship } : {}), ...(i.digital ? { d: 1 } : {}) };
    const r = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
    return `${appUrl.replace(/#.*$/, "").replace(/\/+$/, "")}/#/approve?r=${r}`;
}
/** The link for the owner's approval of one buy the trading rules hold back (trading.js). */
export { tradeApprovalLink } from "./trading.js";
/**
 * The approvals the derive can see for `wallet` at `now` (seconds): from the floor, passing used and
 * expired ones uncounted, until `MAX_APPROVAL_SCAN` others or `MAX_APPROVAL_READS` slots, stopping
 * at the first empty slot.
 */
export async function readApprovals(reader, viewingKey, wallet, now = BigInt(Math.floor(Date.now() / 1000))) {
    const floor = await reader.getApprovalFloor(approvalFloorKey(viewingKey, wallet));
    const approvals = [];
    let checked = 0;
    for (let n = floor; n < floor + BigInt(MAX_APPROVAL_READS) && checked < MAX_APPROVAL_SCAN; n++) {
        const slot = approvalSlot(viewingKey, wallet, n);
        const a = await reader.getPurchaseApproval(slot);
        if (!a)
            return { floor, approvals, free: n };
        if (!a.used && a.expiresAt >= now)
            checked += 1;
        approvals.push({ ...a, n, slot });
    }
    return { floor, approvals };
}
/** Whether the owner key signed this stored approval (the derive's check, so a forged one is skipped). */
export function approvalSigned(a, p) {
    const message = approvalMessage({ ...p, n: a.n, maxUsdc: a.maxUsdc, expiresAt: a.expiresAt, intentHash: a.intentHash });
    // The registry keeps the owner key's x coordinate (`check_ecdsa_signature`): either point.
    const x = BigInt(p.ownerPublicKey).toString(16).padStart(64, "0");
    for (const prefix of ["02", "03"]) {
        try {
            if (ec.starkCurve.verify(new ec.starkCurve.Signature(a.signatureR, a.signatureS), num.toHex(message), prefix + x))
                return true;
        }
        catch {
            // not a point, or a malformed signature: try the other, then refuse
        }
    }
    return false;
}
/**
 * The approval the derive would take for a purchase of `value` (base units) at `now` (seconds): the
 * first one from the floor that is unused, unexpired, signed by the owner and covers it, as in
 * `use_approval`. `mine` is the one approving this very purchase (its intent), when there is one.
 */
export async function findApproval(reader, p) {
    const { approvals } = await readApprovals(reader, p.viewingKey, p.wallet, p.now);
    let usable;
    let mine;
    for (const a of approvals) {
        a.signed = approvalSigned(a, p);
        const live = !a.used && a.expiresAt >= p.now && a.signed;
        // A buy's approval names its token (`requireIntent`): the derive takes only those.
        if (live && p.value <= a.maxUsdc && usable === undefined && (!p.requireIntent || a.intentHash === p.intentHash))
            usable = a;
        if (live && p.intentHash !== undefined && a.intentHash === p.intentHash)
            mine = a;
    }
    return { usable, mine, approvals };
}
