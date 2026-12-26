/** Types of guardrails.js, the codec the app and the BNB skill share. */
export const DOMAIN: bigint
export const MASK_248: bigint
export function digest(...words: bigint[]): bigint
export function packRules(rules: bigint[]): bigint[]
export function unpackRules(words: bigint[]): bigint[]
export function splitPolicy(envelope: bigint[]): { core: bigint[]; recipients: { address: bigint; limit: bigint }[]; rules?: bigint[] }
export function committedPolicy(envelope: bigint[]): bigint[]
export function policyHash(envelope: bigint[]): bigint
export const COUNTERS: number
export const BOOK_WORDS: number
export function identityKey(vault: bigint | string, k: bigint, registry: bigint | string): bigint
export function slotOf(id: bigint, chain: bigint, index: bigint): bigint
export function openRecord(id: bigint, chain: bigint, index: bigint, salt: bigint, masked: bigint[]): bigint[]
/** A record's trading book: a `TradingRecord` (core/trading.ts) whose rules are still words. */
export interface TradingBook {
  ruleWords: bigint[]
  day: bigint
  dayPnl: bigint
  dayStartEquity: bigint
  realized: bigint
  hwm: bigint
  streak: number
  pausedUntil: bigint
  ddStopped: boolean
  lastAt: bigint
  pending: { kind: number; token: bigint; amount: bigint; tracked: bigint; booked: bigint; cost: bigint }
  positions: { token: bigint; qty: bigint; cost: bigint; openedAt: bigint; entryX128: bigint; stopX128: bigint; peakX128: bigint; depthUsd: bigint }[]
  cooldowns: { token: bigint; until: bigint }[]
}
export function decodeBook(words: bigint[]): TradingBook
export function approvalMark(id: bigint, chain: bigint, n: bigint): bigint
export function approvalSlot(id: bigint, chain: bigint, n: bigint): bigint
export function sealApproval(
  id: bigint,
  chain: bigint,
  n: bigint,
  a: { token: bigint; maxUsd: bigint; expiresAt: bigint; r: bigint | string; s: bigint | string; v: number }
): bigint[]
export function openApproval(
  id: bigint,
  chain: bigint,
  n: bigint,
  sealed: bigint[]
): { number: bigint; token: bigint; maxUsd: bigint; expiresAt: bigint; r: bigint; s: bigint; v: bigint } | undefined
