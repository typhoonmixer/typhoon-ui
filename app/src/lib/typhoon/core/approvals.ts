// The owner's approval of one real-world purchase (contracts/src/registry.cairo, `approve_purchase`).
//
// A service the owner set to "ask me every time" (or "on its own up to $X", above X) lets the
// agent bridge USDC to its wallet only with the owner's approval of that purchase. The agent sends
// the owner a link (`approvalLink`) with the purchase; the owner's browser shows it, signs it with
// the vault's owner key (no wallet popup) and stores it on the registry through the paymaster. The
// guardrails derive takes the first approval that may still be used, inside the proof; the settle
// marks it used. Keyed by the viewing key k, so only the owner and the agent find it:
//
//   slot_n   = h('TYPHOON_APPROVAL_SLOT:V1', k, wallet, n)          where approval n is stored
//   floor    = h('TYPHOON_APPROVAL_FLOOR:V1', k, wallet)            → the first n that may be live
//   secret   = h('TYPHOON_APPROVAL_SECRET:V1', k)
//   message  = owner_action_hash(chain, registry, 'approve_purchase', n,
//                                [secret, wallet, max_usdc, expires_at, intent_hash])
//   intent   = h('TYPHOON_PURCHASE_INTENT:V1', kind, max_usdc, len, words(order, what, where, note[, link[, image]]))

import { type BigNumberish, num } from "starknet";
import { ownerActionHash } from "./auth.ts";
import type { StoredApproval, TyphoonReader } from "./chain.ts";
import { MAX_APPROVAL_READS, MAX_APPROVAL_SCAN, OWNER_ACTIONS, TAGS } from "./constants.ts";
import { poseidon } from "./crypto.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));

export function approvalSecret(viewingKey: bigint): bigint {
  return poseidon([TAGS.APPROVAL_SECRET, viewingKey]);
}

export function approvalSlot(viewingKey: bigint, wallet: bigint, n: bigint): bigint {
  return poseidon([TAGS.APPROVAL_SLOT, viewingKey, wallet, n]);
}

export function approvalFloorKey(viewingKey: bigint, wallet: bigint): bigint {
  return poseidon([TAGS.APPROVAL_FLOOR, viewingKey, wallet]);
}

/** What the owner key signs for approval `n` of a purchase through `wallet` (`approval_message`). */
export function approvalMessage(p: {
  chainId: BigNumberish;
  registry: BigNumberish;
  viewingKey: bigint;
  wallet: bigint;
  n: bigint;
  maxUsdc: bigint;
  expiresAt: bigint;
  intentHash: bigint;
}): bigint {
  return ownerActionHash({
    chainId: p.chainId,
    target: p.registry,
    action: OWNER_ACTIONS.APPROVE_PURCHASE,
    nonce: p.n,
    params: [approvalSecret(p.viewingKey), p.wallet, p.maxUsdc, p.expiresAt, p.intentHash],
  });
}

/** One purchase the agent asks the owner to approve: what the owner sees, and what is signed. */
export interface PurchaseIntent {
  /** The service (`SERVICES` in ./services.ts). */
  kind: number;
  /**
   * The most the agent may move to the service's wallet for it, in USDC base units: the price,
   * Laso's fee and Circle's bridge fee.
   */
  maxUsdc: bigint;
  /** The agent's order id, to match the approval to the order. */
  order: string;
  /** What is bought, in plain words ("US prepaid card, $25"). */
  what: string;
  /** Where or to whom: the shop, the brand, the person. */
  where?: string;
  /** Why, in the agent's words. */
  note?: string;
  /** The product's page at the shop (https), for the owner to check it is the right one. */
  link?: string;
  /** The product's photo, from its page (https; only with a link). */
  image?: string;
  /** Where it is delivered: the owner's delivery address, as the agent will give it to the shop. */
  ship?: string;
  /** Nothing is delivered (a subscription, a download, a ticket by email). */
  digital?: boolean;
}

/** Bytes, 31 to a felt (big-endian), after their count. */
function textWords(text: string): bigint[] {
  const bytes = new TextEncoder().encode(text);
  const out: bigint[] = [BigInt(bytes.length)];
  for (let i = 0; i < bytes.length; i += 31) {
    let w = 0n;
    for (const b of bytes.slice(i, i + 31)) w = (w << 8n) | BigInt(b);
    out.push(w);
  }
  return out;
}

/** The purchase as one felt: the approval's `intent_hash`. */
export function intentHash(intent: PurchaseIntent): bigint {
  // The link, the photo and where it is delivered are signed too; an intent without them hashes
  // as before they existed (a delivery always makes 8 fields, so the forms cannot collide).
  const text = JSON.stringify(
    intent.ship !== undefined || intent.digital
      ? [intent.order, intent.what, intent.where ?? "", intent.note ?? "", intent.link ?? "", intent.image ?? "", intent.ship ?? "", intent.digital ? 1 : 0]
      : [intent.order, intent.what, intent.where ?? "", intent.note ?? "", ...(intent.link ? [intent.link, ...(intent.image ? [intent.image] : [])] : [])]
  );
  return poseidon([TAGS.PURCHASE_INTENT, BigInt(intent.kind), intent.maxUsdc, ...textWords(text)]);
}

const MAX_TEXT = 200;
const MAX_LINK = 500;

/** A product page: an https address, nothing else (no scripts, no other schemes). */
export function isProductLink(link: string): boolean {
  if (link.length > MAX_LINK) return false;
  try {
    const u = new URL(link);
    return u.protocol === "https:" && Boolean(u.hostname) && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The intent, checked: a known shape, short texts, an amount above zero. */
export function checkIntent(intent: PurchaseIntent): PurchaseIntent {
  if (!Number.isInteger(intent.kind) || intent.kind <= 0) throw new Error("the purchase names no service");
  if (intent.maxUsdc <= 0n || intent.maxUsdc >= 2n ** 128n) throw new Error("the purchase has no amount");
  if (!/^ord_[0-9a-f]{12}$/.test(intent.order)) throw new Error("the purchase has no order id");
  for (const t of [intent.what, intent.where ?? "", intent.note ?? ""])
    if (t.length > MAX_TEXT) throw new Error("the purchase’s description is too long");
  if (!intent.what.trim()) throw new Error("the purchase says nothing about what it buys");
  if (intent.link !== undefined && !isProductLink(intent.link)) throw new Error("the purchase’s link is not a web page (https)");
  if (intent.image !== undefined && (intent.link === undefined || !isProductLink(intent.image))) throw new Error("the purchase’s photo is not an https image from its page");
  if (intent.ship !== undefined && (!intent.ship.trim() || intent.ship.length > MAX_LINK)) throw new Error("the purchase’s delivery address is not readable");
  if (intent.ship !== undefined && intent.digital) throw new Error("the purchase is both delivered and digital");
  return intent;
}

const b64url = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s: string): string => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** What an approval link carries: the vault and the purchase. Nothing secret. */
export interface ApprovalRequest {
  vault: bigint;
  intent: PurchaseIntent;
}

/** The link the agent sends the owner: the app's approval page with the purchase in the fragment. */
export function approvalLink(appUrl: string, request: ApprovalRequest): string {
  const i = request.intent;
  const body = { v: num.toHex(request.vault), k: i.kind, m: i.maxUsdc.toString(), o: i.order, w: i.what, ...(i.where ? { p: i.where } : {}), ...(i.note ? { n: i.note } : {}), ...(i.link ? { u: i.link } : {}), ...(i.image ? { i: i.image } : {}), ...(i.ship ? { s: i.ship } : {}), ...(i.digital ? { d: 1 } : {}) };
  return `${appUrl.replace(/#.*$/, "").replace(/\/+$/, "")}/#/approve?r=${b64url(JSON.stringify(body))}`;
}

/** The request in an approval link's hash (`#/approve?r=…`), checked; undefined when there is none. */
export function parseApprovalHash(hash: string): ApprovalRequest | undefined {
  const i = hash.indexOf("?");
  const r = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : "").get("r");
  if (!r) return undefined;
  const raw = JSON.parse(fromB64url(r)) as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" ? x : undefined);
  const vault = str(raw.v);
  const max = str(raw.m);
  if (!vault || !/^0x[0-9a-fA-F]{1,64}$/.test(vault) || !max || !/^[0-9]{1,39}$/.test(max)) throw new Error("this approval link is damaged");
  return {
    vault: BigInt(vault),
    intent: checkIntent({
      kind: Number(raw.k),
      maxUsdc: BigInt(max),
      order: str(raw.o) ?? "",
      what: str(raw.w) ?? "",
      ...(str(raw.p) ? { where: str(raw.p) } : {}),
      ...(str(raw.n) ? { note: str(raw.n) } : {}),
      ...(str(raw.u) ? { link: str(raw.u) } : {}),
      ...(str(raw.i) ? { image: str(raw.i) } : {}),
      ...(str(raw.s) ? { ship: str(raw.s) } : {}),
      ...(raw.d === 1 ? { digital: true } : {}),
    }),
  };
}

/** An approval as found on-chain, with its number. */
export interface FoundApproval extends StoredApproval {
  n: bigint;
  slot: bigint;
}

/**
 * The approvals the derive can see for `wallet` at `now` (seconds): from the floor, passing used and
 * expired ones uncounted, until `MAX_APPROVAL_SCAN` others or `MAX_APPROVAL_READS` slots, stopping
 * at the first empty slot. `free` is that slot's number (where the next goes), or undefined when
 * the derive would not look that far.
 */
export async function readApprovals(
  reader: TyphoonReader,
  viewingKey: bigint,
  wallet: bigint,
  now: bigint = BigInt(Math.floor(Date.now() / 1000)),
): Promise<{ floor: bigint; approvals: FoundApproval[]; free?: bigint }> {
  const floor = await reader.getApprovalFloor(approvalFloorKey(viewingKey, wallet));
  const approvals: FoundApproval[] = [];
  let checked = 0;
  for (let n = floor; n < floor + BigInt(MAX_APPROVAL_READS) && checked < MAX_APPROVAL_SCAN; n++) {
    const slot = approvalSlot(viewingKey, wallet, n);
    const a = await reader.getPurchaseApproval(slot);
    if (!a) return { floor, approvals, free: n };
    if (!a.used && a.expiresAt >= now) checked += 1;
    approvals.push({ ...a, n, slot });
  }
  return { floor, approvals };
}

/** Whether a stored approval can still pay for a purchase of `value` at `now` (seconds). */
export function approvalLive(a: StoredApproval, now: bigint, value: bigint): boolean {
  return !a.used && a.expiresAt >= now && value <= a.maxUsdc;
}

export const approvalCall = (registry: BigNumberish, slot: bigint, a: Omit<StoredApproval, "used">) => ({
  contractAddress: num.toHex(big(registry)),
  entrypoint: "approve_purchase",
  calldata: [slot, a.maxUsdc, a.expiresAt, a.intentHash, a.signatureR, a.signatureS].map((x) => num.toHex(x)),
});
