// Guardrails draft (what the human edits) and its conversion to the SDK's Guardrails.
// Ported unchanged from the original app.

import {
  SERVICES,
  serviceByKind,
  serviceMode,
  type Contact,
  type Guardrails,
  type RealWorldService,
  type ServiceMode,
  type ShoppingProfile,
} from "./core/index.ts"
import { formatUnits, parseUnits } from "../units.ts"
import { networkProtocols } from "./networks.ts"
import { bnbSelected } from "../network-choice.ts"
import { type TradingDraft, rulesToTradingDraft, tradingDraftToRules } from "./trading.ts"

/**
 * Blocks in an hour: about 2 s per Starknet block, 0.45 s per BNB Chain testnet block (measured
 * 2026-12-24). Used to turn hours and days into the block counts the rules are written in.
 */
export const BLOCKS_PER_HOUR = bnbSelected ? 8_000n : 1_800n
export const BLOCKS_PER_DAY = 24n * BLOCKS_PER_HOUR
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
  /** The real-world services (Laso) the agent may pay for: only those turned on. */
  services?: ServiceDraft[]
  /** Where purchases are delivered, as the owner types it. Saved with the guardrails. */
  deliveryAddress?: string
  /** Where shops send receipts. Saved with the guardrails. */
  receiptEmail?: string
  /**
   * The trading rules (the Trading tab), when the owner turned trading on: every app use is then a
   * buy or a sale against USDC, held to these rules in every proof. Absent: off.
   */
  trading?: TradingDraft
}

/** One real-world service the owner turned on. */
export interface ServiceDraft {
  kind: number
  /** The most one purchase may cost, fees included, in dollars as typed ("50"). */
  maxPerPurchase: string
  /** Ask the owner every time (the default), buy on its own up to `autoUpTo`, or always. */
  mode: ServiceMode
  /** For "auto-up-to": the most it buys without asking, in dollars as typed. */
  autoUpTo: string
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
  services: [],
  deliveryAddress: "",
  receiptEmail: "",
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

/**
 * The agent's wallet on Base for each real-world service (from the owner's connect signature), and
 * whether the network can pay them (the Privacy Bridge's adapter, mainnet only).
 */
export interface RealWorldFacts {
  walletOf(kind: number): string
}

export function draftToGuardrails(
  d: Draft,
  currentBlock: bigint | undefined,
  tokens: TokenFacts,
  realWorld?: RealWorldFacts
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
    ...servicesOf(d, realWorld),
    ...(d.trading ? { trading: tradingDraftToRules(d.trading, (a) => tokens.nameOf(BigInt(a.trim()))) } : {}),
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

/** An address as the owner reads it: 40 hex digits on BNB Chain, a 64-digit felt on Starknet. */
const addressText = (x: bigint): string => `0x${x.toString(16).padStart(bnbSelected ? 40 : 64, "0")}`

/**
 * The saved guardrails, decrypted, as the draft the owner edits: the inverse of
 * `draftToGuardrails`. `decimals` gives each rule token's decimals (amounts are typed in whole
 * tokens); the expiry becomes the days left from `currentBlock`, rounded up.
 */
export function guardrailsToDraft(
  g: Guardrails,
  currentBlock: bigint | undefined,
  decimals: (token: bigint) => number,
  contacts: Contact[] = [],
  profile: ShoppingProfile = {}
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
    services: (g.realWorld ?? []).map(serviceToDraft),
    deliveryAddress: profile.deliveryAddress ?? "",
    receiptEmail: profile.email ?? "",
    ...(g.trading ? { trading: rulesToTradingDraft(g.trading) } : {}),
  }
}

// Real-world payments (Laso; docs/REAL_WORLD_PAYMENTS.md). Each service the owner turns on has its
// own wallet on Base; the agent bridges USDC to it for each purchase, and the guardrails derive
// checks that bridge: the service is on, the purchase is within its max, and above what the agent
// may buy on its own, the owner approved it. The services are saved in the guardrails, like the
// apps; the delivery address and the receipt email are saved with them (owner-signed, read-only
// for the agent).

const dollarsOf = (units: bigint): string => formatUnits(units, USDC_DECIMALS)

function serviceToDraft(s: RealWorldService): ServiceDraft {
  const mode = serviceMode(s)
  return {
    kind: s.kind,
    maxPerPurchase: dollarsOf(s.maxUsdcPerPurchase),
    mode,
    autoUpTo: mode === "auto-up-to" ? dollarsOf(s.autoMaxUsdc) : "",
  }
}

const serviceName = (kind: number): string => serviceByKind(kind)?.name ?? `Service ${kind}`

/** Card services pay shops that ship things: buying on their own needs a delivery address. */
export const SHIPS_GOODS: readonly number[] = [1, 2]

/** What still has to be filled in before a service may buy on its own (empty: nothing). */
export function autoModeMissing(d: Draft, kind: number): string[] {
  const missing: string[] = []
  if (!(d.receiptEmail ?? "").trim()) missing.push("the email for receipts")
  if (SHIPS_GOODS.includes(kind) && !(d.deliveryAddress ?? "").trim()) missing.push("the delivery address")
  return missing
}

/** The services as the guardrails store them, each with its wallet. */
function servicesOf(d: Draft, realWorld: RealWorldFacts | undefined): Pick<Guardrails, "realWorld"> {
  const services = d.services ?? []
  if (!services.length) return {}
  if (!realWorld)
    throw new Error("Sign with your wallet to set up real-world purchases, then save again.")
  const email = (d.receiptEmail ?? "").trim()
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("Real-world purchases: the email for receipts isn’t a valid email address.")
  return {
    realWorld: services.map((sv) => {
      const name = serviceName(sv.kind)
      const typed = sv.maxPerPurchase.trim().replace(/^\$/, "")
      if (!typed) throw new Error(`${name}: enter the most one purchase can cost.`)
      const max = amount(typed, USDC_DECIMALS, "the most per purchase", name)
      if (max === 0n) throw new Error(`${name}: the most per purchase must be above $0.`)
      let auto = 0n
      if (sv.mode !== "ask") {
        const missing = autoModeMissing(d, sv.kind)
        if (missing.length)
          throw new Error(`${name}: to let it buy without asking you, add ${missing.join(" and ")} first.`)
      }
      if (sv.mode === "auto") auto = max
      if (sv.mode === "auto-up-to") {
        const up = sv.autoUpTo.trim().replace(/^\$/, "")
        if (!up) throw new Error(`${name}: enter the most it can spend without asking you.`)
        auto = amount(up, USDC_DECIMALS, "the most without asking", name)
        if (auto === 0n) throw new Error(`${name}: use an amount above $0, or choose “Ask me every time”.`)
        if (auto > max) throw new Error(`${name}: what it can spend without asking can’t be more than its most per purchase.`)
      }
      return { kind: sv.kind, wallet: BigInt(realWorld.walletOf(sv.kind)), maxUsdcPerPurchase: max, autoMaxUsdc: auto }
    }),
  }
}

/** The delivery address and receipt email, as saved with the guardrails (only with a service on). */
export function draftToProfile(d: Draft): ShoppingProfile {
  if (!(d.services ?? []).length) return {}
  return {
    ...((d.deliveryAddress ?? "").trim() ? { deliveryAddress: d.deliveryAddress!.trim() } : {}),
    ...((d.receiptEmail ?? "").trim() ? { email: d.receiptEmail!.trim() } : {}),
  }
}

const same = (a: string, b: bigint): boolean => {
  try {
    return a.trim() !== "" && BigInt(a.trim()) === b
  } catch {
    return false
  }
}

/** The USDC rule's index, or -1. */
export function usdcRule(d: Draft, usdc: bigint): number {
  return d.rules.findIndex((r) => same(r.token, usdc))
}

/** The service's draft, when it is on. */
export function serviceDraft(d: Draft, kind: number): ServiceDraft | undefined {
  return (d.services ?? []).find((s) => s.kind === kind)
}

/** Weekly spending for purchases, when USDC has no limit yet: four purchases at the max. */
const periodFor = (perPurchase: string): string => String(Math.max(Number(perPurchase) * 4, 0) || 200)

/**
 * Turns a service on, in "Ask me every time", with Laso's suggested max per purchase. On a network
 * with the Privacy Bridge (`bridgeOut`), the bridge is allowed (it is how USDC reaches the
 * service's wallet), and USDC gets a limit if it has none (`usdc`): a purchase is a USDC payment.
 * Returns whether a USDC limit was added, for the page to say.
 */
export function turnOnService(
  d: Draft,
  kind: number,
  p: { bridgeOut?: bigint; usdc?: bigint }
): { usdcAdded: boolean } {
  const info = serviceByKind(kind)
  const services = d.services ?? []
  if (!services.some((s) => s.kind === kind)) {
    services.push({ kind, maxPerPurchase: String(info?.suggestedMaxUsd ?? 50), mode: "ask", autoUpTo: "" })
    services.sort((a, b) => a.kind - b.kind)
  }
  d.services = services
  if (p.bridgeOut !== undefined && !d.protocols.some((x) => same(x, p.bridgeOut!)))
    d.protocols.push(`0x${p.bridgeOut.toString(16)}`)
  let usdcAdded = false
  if (p.usdc !== undefined && usdcRule(d, p.usdc) < 0 && !hasUsdcDraft(d)) {
    const max = serviceDraft(d, kind)!.maxPerPurchase
    d.rules.push({ token: `0x${p.usdc.toString(16)}`, perTx: max, perWindow: periodFor(max) })
    usdcAdded = true
  }
  return { usdcAdded }
}

/** Turns a service off; with the last one off, the bridge leaves the apps (it is offered nowhere else). */
export function turnOffService(d: Draft, kind: number, p: { bridgeOut?: bigint }): void {
  d.services = (d.services ?? []).filter((s) => s.kind !== kind)
  if (!d.services.length && p.bridgeOut !== undefined)
    d.protocols = d.protocols.filter((x) => !same(x, p.bridgeOut!))
}

/** Every service the page offers, in order. */
export const REAL_WORLD_SERVICES = SERVICES
