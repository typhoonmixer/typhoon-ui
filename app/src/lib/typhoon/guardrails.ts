// Guardrails draft (what the human edits) and its conversion to the SDK's Guardrails.
// Ported unchanged from the original app.

import type { Contact, Guardrails } from "./core/index.ts"
import { formatUnits, parseUnits } from "../units.ts"
import { networkProtocols } from "./networks.ts"

/** ≈ 2 s per Starknet block. Only used to translate days/hours into block counts for display. */
export const BLOCKS_PER_HOUR = 1_800n
export const BLOCKS_PER_DAY = 43_200n
export const WINDOW_PRESETS: [string, bigint][] = [
  ["1 hour", BLOCKS_PER_HOUR],
  ["1 day", BLOCKS_PER_DAY],
  ["1 week", 7n * BLOCKS_PER_DAY],
]

/** One token's spending limits, as typed (amounts in whole tokens, e.g. "12.5"). */
export interface RuleDraft {
  token: string
  perTx: string
  /** The most per window (the period chosen in `Draft.window`: an hour, a day or a week). */
  perWindow: string
}

export interface Draft {
  expiry: "never" | "days"
  expiryDays: string
  window: string
  maxTxs: string
  allowWithdraw: boolean
  enforceAllowlist: boolean
  rules: RuleDraft[]
  recipients: string[]
  /**
   * The owner's name for each recipient, by index ("John"), so the agent can be told whom to pay
   * by name. Empty = no name. Absent in drafts saved before names existed.
   */
  recipientNames?: string[]
  /**
   * Each recipient's own limit, by index, in dollars as typed ("20"): the most one payment to it
   * may be worth, all tokens together. Empty = no limit of its own.
   */
  recipientLimits?: string[]
  /** The DeFi protocols (their STRK20 adapters' addresses) the agent may swap or stake through. */
  protocols: string[]
  /**
   * Limits for all tokens, in dollars (USDC), as typed ("100"): the most one payment may be worth,
   * and the most per period, across every token without a limit of its own. Empty = none.
   */
  usdcPerTx?: string
  usdcPerWindow?: string
}

export const newRule = (): RuleDraft => ({
  token: "",
  perTx: "",
  perWindow: "",
})

/**
 * A new agent's guardrails: every app available on the network (`chainId`, `registry`) is allowed
 * from the start; without a network, none.
 */
export const defaultDraft = (network?: { chainId: string; registry: string }): Draft => ({
  expiry: "days",
  expiryDays: "30",
  window: BLOCKS_PER_DAY.toString(),
  maxTxs: "10",
  allowWithdraw: true,
  enforceAllowlist: false,
  rules: [],
  recipients: [""],
  recipientNames: [""],
  recipientLimits: [""],
  protocols: network
    ? networkProtocols(network.chainId, network.registry).available.map((p) => `0x${p.adapter.toString(16)}`)
    : [],
  usdcPerTx: "",
  usdcPerWindow: "",
})

/** USDC has 6 decimals: "$100" is 100_000_000 USDC base units. */
export const USDC_DECIMALS = 6

/** "Max $ per payment for Agent 1". */
export function usdcPerPaymentLabel(agent: string): string {
  return `Max $ per payment for ${agent}`
}

/** "Max $ per day for Agent 1" / "Max $ every 3 days for Agent 1". */
export function usdcPerPeriodLabel(window: string, agent: string): string {
  return `Max $ ${perPeriod(window)} for ${agent}`
}

/** Whether the owner filled in the limits for all tokens (either field). */
export function hasUsdcDraft(d: Draft): boolean {
  return Boolean((d.usdcPerTx ?? "").trim() || (d.usdcPerWindow ?? "").trim())
}

/** How the guardrails encoding learns each token's decimals and name (never asked of the owner). */
export interface TokenFacts {
  /** The token's decimals, or undefined when they are not known (yet). */
  decimalsOf(token: bigint): number | undefined
  /** What to call the token in an error message ("tUSD"). */
  nameOf(token: bigint): string
}

/** "hour", "day", "week", or "3 days": the period a window of this many blocks lasts. */
export function windowUnit(window: string): string {
  const p = WINDOW_PRESETS.find(([, b]) => b.toString() === window)
  if (p) return p[0].replace(/^1 /, "")
  try {
    const b = BigInt(window)
    if (b % BLOCKS_PER_DAY === 0n) return `${b / BLOCKS_PER_DAY} days`
    if (b % BLOCKS_PER_HOUR === 0n) return `${b / BLOCKS_PER_HOUR} hours`
  } catch {
    /* fall through */
  }
  return "period"
}

/** "per day", or "every 3 days": how a limit per window reads. */
export function perPeriod(window: string): string {
  const u = windowUnit(window)
  return /^\d/.test(u) ? `every ${u}` : `per ${u}`
}

/** "daily", "hourly", "weekly", or "every 3 days": adjective for the period. */
export function periodAdj(window: string): string {
  const u = windowUnit(window)
  return { hour: "hourly", day: "daily", week: "weekly" }[u] ?? `every ${u}`
}

/**
 * What a preset period lasts, in plain words: "every 24 hours", "every hour", "every 7 days".
 * Custom lengths: "every 3 days".
 */
export function periodLength(window: string): string {
  const u = windowUnit(window)
  return (
    { hour: "every hour", day: "every 24 hours", week: "every 7 days" }[u] ??
    `every ${u}`
  )
}

/** "Max tUSD per payment", or "Max amount per payment" when no token is picked yet. */
export function maxPerPayment(symbol?: string): string {
  return symbol ? `Max ${symbol} per payment` : "Max amount per payment"
}

/** "Max tUSD per day" / "Max tUSD every 3 days", or "Max amount per day" with no token. */
export function maxPerPeriod(window: string, symbol?: string): string {
  const what = symbol ?? "amount"
  return `Max ${what} ${perPeriod(window)}`
}

const isAddress = (s: string) => /^0x[0-9a-fA-F]{1,64}$/.test(s.trim())

/** Turns what the owner typed into base units, with an error a non-technical owner can act on. */
function amount(
  value: string,
  decimals: number,
  what: string,
  token: string
): bigint {
  const v = value.trim()
  if (!/^\d+(\.\d+)?$/.test(v))
    throw new Error(`${token}: enter ${what} as a number, like 12.5.`)
  const frac = v.split(".")[1] ?? ""
  if (frac.length > decimals)
    throw new Error(
      decimals === 0
        ? `${token}: ${what} must be a whole number.`
        : `${token}: ${what} can have at most ${decimals} digits after the point.`
    )
  return parseUnits(v, decimals)
}

export function draftToGuardrails(
  d: Draft,
  currentBlock: bigint | undefined,
  tokens: TokenFacts
): Guardrails {
  const current = currentBlock ?? 0n
  const days = BigInt(d.expiryDays || "0")
  return {
    expiryBlock:
      d.expiry === "never"
        ? 0n
        : current + (days > 0n ? days : 1n) * BLOCKS_PER_DAY,
    windowBlocks: BigInt(d.window),
    maxTxsPerWindow: Number(d.maxTxs || "0"),
    allowWithdraw: d.allowWithdraw,
    enforceAllowlist: d.enforceAllowlist,
    tokenRules: d.rules.map((r, i) => {
      if (!r.token.trim()) throw new Error(`Pick a token for limit ${i + 1}.`)
      if (!isAddress(r.token))
        throw new Error(`Limit ${i + 1}: that token address isn’t valid.`)
      const token = BigInt(r.token.trim())
      const name = tokens.nameOf(token)
      const decimals = tokens.decimalsOf(token)
      if (decimals === undefined)
        throw new Error(
          `We couldn’t read ${name}’s details. Check that its address is right.`
        )
      return {
        token,
        maxPerTx: amount(r.perTx, decimals, "the most per payment", name),
        maxPerWindow: amount(
          r.perWindow,
          decimals,
          `the most ${perPeriod(d.window)}`,
          name
        ),
      }
    }),
    ...recipientsOf(d),
    protocols: d.protocols.map((p) => BigInt(p)),
    ...usdcLimits(d),
  }
}

/** The listed wallets, and each one's own limit in USDC base units when any has one. */
function recipientsOf(d: Draft): Pick<Guardrails, "recipients" | "recipientMaxUsdcPerTx"> {
  if (!d.enforceAllowlist) return { recipients: [] }
  const recipients: bigint[] = []
  const limits: bigint[] = []
  d.recipients.forEach((r, i) => {
    if (!r.trim()) return
    if (!isAddress(r))
      throw new Error(`Recipient ${recipients.length + 1} isn’t a valid wallet address.`)
    recipients.push(BigInt(r.trim()))
    const typed = (d.recipientLimits?.[i] ?? "").trim().replace(/^\$/, "")
    const name = (d.recipientNames?.[i] ?? "").trim() || `Wallet ${i + 1}`
    const limit = typed ? amount(typed, USDC_DECIMALS, "the most per payment", name) : 0n
    if (typed && limit === 0n)
      throw new Error(`${name}: use a limit above $0, or leave it empty for no limit of its own.`)
    limits.push(limit)
  })
  return limits.some((l) => l !== 0n) ? { recipients, recipientMaxUsdcPerTx: limits } : { recipients }
}

/** Bytes a recipient's name may take (one felt, UTF-8). */
export const MAX_RECIPIENT_NAME_BYTES = 31

export const nameTooLong = (name: string): boolean =>
  new TextEncoder().encode(name.trim()).length > MAX_RECIPIENT_NAME_BYTES

/**
 * The names the owner gave the wallets on the list, checked in plain words: only for listed
 * wallets, each name used once. None when the list is off.
 */
export function draftToContacts(d: Draft): Contact[] {
  if (!d.enforceAllowlist) return []
  const names = d.recipientNames ?? []
  const out: Contact[] = []
  const seen = new Map<string, number>()
  d.recipients.forEach((r, i) => {
    const name = (names[i] ?? "").trim()
    if (!r.trim() || !name || !isAddress(r)) return
    if (nameTooLong(name))
      throw new Error(`The name “${name}” is too long. Use a shorter one (up to ${MAX_RECIPIENT_NAME_BYTES} letters).`)
    const key = name.toLowerCase()
    const other = seen.get(key)
    if (other !== undefined)
      throw new Error(`Wallets ${other + 1} and ${i + 1} are both named “${name}”. Give each a different name.`)
    seen.set(key, i)
    out.push({ name, address: BigInt(r.trim()) })
  })
  return out
}

/** The limits for all tokens, in USDC base units, from the dollars the owner typed. */
function usdcLimits(
  d: Draft
): { usdcMaxPerTx: bigint; usdcMaxPerWindow: bigint } | Record<string, never> {
  if (!hasUsdcDraft(d)) return {}
  const tx = (d.usdcPerTx ?? "").trim()
  const win = (d.usdcPerWindow ?? "").trim()
  const what = "Limits for all tokens"
  if (!tx || !win)
    throw new Error(
      `${what}: fill in both the most per payment and the most ${perPeriod(d.window)}, or leave both empty.`
    )
  const perTx = amount(tx.replace(/^\$/, ""), USDC_DECIMALS, "the most per payment", what)
  const perWindow = amount(
    win.replace(/^\$/, ""),
    USDC_DECIMALS,
    `the most ${perPeriod(d.window)}`,
    what
  )
  if (perTx === 0n || perWindow === 0n)
    throw new Error(`${what}: use amounts above $0, or leave both empty.`)
  if (perTx > perWindow)
    throw new Error(
      `${what}: the most per payment can’t be more than the most ${perPeriod(d.window)}.`
    )
  return { usdcMaxPerTx: perTx, usdcMaxPerWindow: perWindow }
}

const addressText = (x: bigint): string => `0x${x.toString(16).padStart(64, "0")}`

/**
 * The saved guardrails, decrypted, as the draft the owner edits: the inverse of
 * `draftToGuardrails`. `decimals` gives each rule token's decimals (amounts are typed in whole
 * tokens); the expiry becomes the days left from `currentBlock`, rounded up.
 */
export function guardrailsToDraft(
  g: Guardrails,
  currentBlock: bigint | undefined,
  decimals: (token: bigint) => number,
  contacts: Contact[] = []
): Draft {
  const nameOf = new Map(contacts.map((c) => [c.address, c.name]))
  const left = g.expiryBlock === 0n ? 0n : g.expiryBlock - (currentBlock ?? 0n)
  const days = left <= 0n ? 1n : (left + BLOCKS_PER_DAY - 1n) / BLOCKS_PER_DAY
  const usdc = g.usdcMaxPerTx && g.usdcMaxPerWindow
  return {
    expiry: g.expiryBlock === 0n ? "never" : "days",
    expiryDays: g.expiryBlock === 0n ? "30" : days.toString(),
    window: g.windowBlocks.toString(),
    maxTxs: g.maxTxsPerWindow.toString(),
    allowWithdraw: g.allowWithdraw,
    enforceAllowlist: g.enforceAllowlist,
    rules: g.tokenRules.map((r) => ({
      token: addressText(r.token),
      perTx: formatUnits(r.maxPerTx, decimals(r.token)),
      perWindow: formatUnits(r.maxPerWindow, decimals(r.token)),
    })),
    recipients: g.recipients.length ? g.recipients.map(addressText) : [""],
    recipientNames: g.recipients.length ? g.recipients.map((r) => nameOf.get(r) ?? "") : [""],
    recipientLimits: g.recipients.length
      ? g.recipients.map((_, j) => {
          const limit = g.recipientMaxUsdcPerTx?.[j] ?? 0n
          return limit ? formatUnits(limit, USDC_DECIMALS) : ""
        })
      : [""],
    protocols: g.protocols.map((x) => `0x${x.toString(16)}`),
    usdcPerTx: usdc ? formatUnits(g.usdcMaxPerTx!, USDC_DECIMALS) : "",
    usdcPerWindow: usdc ? formatUnits(g.usdcMaxPerWindow!, USDC_DECIMALS) : "",
  }
}
