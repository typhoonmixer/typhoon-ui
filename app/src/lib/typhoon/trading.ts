// The Trading tab's draft (what the owner types) and its conversion to the trading rules the
// guardrails carry (core/trading.ts, enforced by the derive in every proof). Dollars and percents as
// typed; empty turns a rule off. Technical detail: docs/TRADING.md.

import {
  DAY,
  HOUR,
  MAX_COOL_OFF,
  MAX_POSITIONS,
  MAX_TRADING_TOKENS,
  defaultTradingRules,
  type TradingRules,
} from "./core/index.ts"
import { formatUnits, parseUnits } from "../units.ts"

export interface TradingDraft {
  /** The tokens on the list, as addresses. */
  tokens: string[]
  /** Inactive list in this editor only. Never serialized into the on-chain rules. */
  otherTokens?: string[]
  /** "allow": it may buy only these. "block": it may buy anything but these. */
  list: "allow" | "block"
  /** It may only trade: no payments, withdrawals or transfers out. */
  onlyTrade: boolean
  /** "ask" (the default): every buy needs your OK. "auto-up-to": on its own up to `autoUpTo`. */
  mode: "ask" | "auto-up-to"
  autoUpTo: string
  /** Hours a looser change waits before it applies (12 to 24 suggested). */
  coolOffHours: string
  /** The money it trades with ($). */
  bank: string
  /** Position size: a fixed $ amount, a % of the bank, and/or the risk % (with a stop). */
  sizeUsd: string
  sizePercent: string
  riskPercent: string
  winsGrow: boolean
  /** The most of the bank in open positions (%). */
  exposurePercent: string
  maxPositions: string
  /** Never add to a position (losing positions never get adds anyway). */
  noAdds: boolean
  slippagePercent: string
  /** The daily loss cap: $ and/or % of the day's starting money; the day starts at this UTC hour. */
  dayLossUsd: string
  dayLossPercent: string
  dayStartHour: string
  /** After this many losing sales in a row, a pause of this many minutes. */
  streakLosses: string
  streakPauseMinutes: string
  /** After a losing sale of a token, no buy of it for this many minutes, or until tomorrow. */
  reentryMinutes: string
  reentryNextDay: boolean
  /** Stop buying once the money is this % below its high, until you restart. */
  drawdownPercent: string
  /** Raised by a restart (Trading page). Kept as is. */
  restart: string
  /** Don't buy after the price rose more than this % in the last hour. */
  latePercent: string
  /** Don't buy in a pool with less than this much money in it ($). */
  minLiquidityUsd: string
  /** Stops. */
  stopPercent: string
  stopRange: string
  breakevenPercent: string
  trailStartPercent: string
  trailPercent: string
  timeStopHours: string
  timeStopGainPercent: string
  flatHours: string
  flatBandPercent: string
  maxHoldDays: string
  drainPercent: string
}

const pct = (bps: number): string => (bps === 0 ? "" : trim(bps / 100))
const trim = (n: number): string => String(Number(n.toFixed(2)))
const usd = (units: bigint): string => (units === 0n ? "" : formatUnits(units, 6))
/** Seconds in a unit (hours, minutes, days), to 6 decimals: `duration` reads it back to the second. */
const inUnit = (secs: bigint, unit: number): string => (secs === 0n ? "" : String(Number((Number(secs) / unit).toFixed(6))))
const hours = (secs: bigint): string => inUnit(secs, 3600)
const minutes = (secs: bigint): string => inUnit(secs, 60)

/** The rules as the owner's draft. */
export function rulesToTradingDraft(r: TradingRules): TradingDraft {
  return {
    tokens: r.tokens.map((t) => `0x${t.toString(16).padStart(64, "0")}`),
    list: r.blockList ? "block" : "allow",
    onlyTrade: r.noWithdrawals,
    mode: r.auto ? "auto-up-to" : "ask",
    autoUpTo: r.auto ? usd(r.autoMaxUsd) : "",
    coolOffHours: hours(r.coolOffSecs) || "0",
    bank: usd(r.bankUsd),
    sizeUsd: usd(r.sizeUsd),
    sizePercent: pct(r.sizeBps),
    riskPercent: pct(r.riskBps),
    winsGrow: r.winsGrow,
    exposurePercent: pct(r.exposureBps),
    maxPositions: String(r.maxPositions),
    noAdds: r.noAdds,
    slippagePercent: pct(r.slippageBps),
    dayLossUsd: usd(r.dayLossUsd),
    dayLossPercent: pct(r.dayLossBps),
    dayStartHour: inUnit(BigInt(r.dayStartSecs), 3600) || "0",
    streakLosses: r.streakLosses ? String(r.streakLosses) : "",
    streakPauseMinutes: minutes(r.streakPauseSecs),
    reentryMinutes: minutes(r.reentrySecs),
    reentryNextDay: r.reentrySameDay,
    drawdownPercent: pct(r.drawdownBps),
    restart: r.restart.toString(),
    latePercent: pct(r.lateBps),
    minLiquidityUsd: usd(r.minLiquidityUsd),
    stopPercent: pct(r.stopBps),
    stopRange: r.stopRangeTenths ? trim(r.stopRangeTenths / 10) : "",
    breakevenPercent: pct(r.breakevenBps),
    trailStartPercent: pct(r.trailStartBps),
    trailPercent: pct(r.trailBps),
    timeStopHours: hours(r.timeStopSecs),
    timeStopGainPercent: pct(r.timeStopGainBps),
    flatHours: hours(r.flatSecs),
    flatBandPercent: pct(r.flatBandBps),
    maxHoldDays: inUnit(r.maxHoldSecs, 86400),
    drainPercent: pct(r.drainBps),
  }
}

/** A new owner's trading draft: every buy asks first, with the suggested limits. */
export function defaultTradingDraft(bank = "1000"): TradingDraft {
  return rulesToTradingDraft(defaultTradingRules(parseUnits(bank, 6)))
}

const clean = (x: string): string => x.trim().replace(/^\$/, "").replace(/%$/, "").replace(/,/g, "")

/** Reads what the owner typed, with an error they can act on. Empty: off (0). */
class Reader {
  private fail(what: string, how: string): never {
    throw new Error(`Trading: ${what} ${how}`)
  }
  private number(x: string, what: string, decimals: number): bigint {
    const v = clean(x)
    if (!v) return 0n
    if (!/^\d+(\.\d+)?$/.test(v)) this.fail(what, "must be a number, like 12.5.")
    if ((v.split(".")[1] ?? "").length > decimals)
      this.fail(what, decimals === 0 ? "must be a whole number." : `can have at most ${decimals} digits after the point.`)
    return parseUnits(v, decimals)
  }
  dollars(x: string, what: string): bigint {
    return this.number(x, what, 6)
  }
  /** A percent as basis points, below `max` % (inclusive when `inclusive`). */
  percent(x: string, what: string, max = 100, inclusive = true): number {
    const bps = this.number(x, what, 2)
    if (inclusive ? bps > BigInt(max * 100) : bps >= BigInt(max * 100))
      this.fail(what, inclusive ? `can be at most ${max}%.` : `must be below ${max}%.`)
    return Number(bps)
  }
  /** A duration as seconds (`unit` seconds each, to the nearest second), at most `max` seconds. */
  duration(x: string, what: string, unit: bigint, max = 315_360_000n): bigint {
    const millionths = this.number(x, what, 6)
    const secs = (millionths * unit + 500_000n) / 1_000_000n
    if (secs > max) this.fail(what, "is too long.")
    return secs
  }
  /** A multiple with one decimal ("1.5"), as tenths, at most 100. */
  tenths(x: string, what: string): number {
    const v = this.number(x, what, 1)
    if (v > 1_000n) this.fail(what, "can be at most 100.")
    return Number(v)
  }
  whole(x: string, what: string): number {
    return Number(this.number(x, what, 0))
  }
}

/**
 * The trading rules from the draft. `tokenName` names a token in an error. Throws an error in plain
 * words for anything the derive would refuse.
 */
export function tradingDraftToRules(t: TradingDraft, tokenName: (address: string) => string = (a) => a): TradingRules {
  const r = new Reader()
  const tokens: bigint[] = []
  for (const [i, a] of t.tokens.entries()) {
    if (!a.trim()) continue
    if (!/^0x[0-9a-fA-F]{1,64}$/.test(a.trim())) throw new Error(`Trading: token ${i + 1} isn’t a valid token address.`)
    const token = BigInt(a.trim())
    if (tokens.includes(token)) throw new Error(`Trading: ${tokenName(a)} is on the list twice.`)
    tokens.push(token)
  }
  if (tokens.length > MAX_TRADING_TOKENS) throw new Error(`Trading: list at most ${MAX_TRADING_TOKENS} tokens.`)
  if (t.list === "allow" && !tokens.length)
    throw new Error("Trading: add the tokens it may buy, or switch to “Any token except…”.")
  const bank = r.dollars(t.bank, "the trading money")
  if (bank === 0n) throw new Error("Trading: enter how much money it trades with.")
  const autoMax = t.mode === "auto-up-to" ? r.dollars(t.autoUpTo, "the most it buys without asking") : 0n
  if (t.mode === "auto-up-to" && autoMax === 0n)
    throw new Error("Trading: enter the most it can buy without asking you, or choose “Ask me for every buy”.")
  const maxPositions = r.whole(t.maxPositions, "the most open positions")
  if (maxPositions < 1 || maxPositions > MAX_POSITIONS)
    throw new Error(`Trading: the most open positions must be between 1 and ${MAX_POSITIONS}.`)
  const slippageBps = r.percent(t.slippagePercent, "the price protection", 10)
  if (slippageBps === 0) throw new Error("Trading: enter the price protection, between 0.01% and 10% (3% is usual).")
  const dayStart = r.duration(t.dayStartHour, "the hour the trading day starts", HOUR, DAY - 1n)
  const stopBps = r.percent(t.stopPercent, "the stop", 100, false)
  const stopRange = r.tenths(t.stopRange, "the daily-range stop")
  const riskBps = r.percent(t.riskPercent, "the risk per trade")
  if (riskBps && !stopBps && !stopRange)
    throw new Error("Trading: sizing by risk needs a stop. Set the stop below the buy price.")
  const streakLosses = r.whole(t.streakLosses, "the losing streak")
  const streakPause = r.duration(t.streakPauseMinutes, "the pause after a losing streak", 60n)
  if (streakLosses && !streakPause) throw new Error("Trading: enter how long it pauses after a losing streak.")
  const trailBps = r.percent(t.trailPercent, "the trailing stop", 100, false)
  const trailStart = r.percent(t.trailStartPercent, "when the trailing stop starts", 10_000)
  if (trailStart && !trailBps) throw new Error("Trading: enter how far below the high the trailing stop follows.")
  const timeStop = r.duration(t.timeStopHours, "the time stop", HOUR)
  const timeGain = r.percent(t.timeStopGainPercent, "the time stop’s gain", 10_000)
  if (timeGain && !timeStop) throw new Error("Trading: enter after how many hours the time stop applies.")
  const flat = r.duration(t.flatHours, "the flat stop", HOUR)
  const flatBand = r.percent(t.flatBandPercent, "the flat stop’s band", 100)
  if (flat && !flatBand) throw new Error("Trading: enter how close to the buy price counts as flat.")
  if (flatBand && !flat) throw new Error("Trading: enter after how many hours a flat position is sold.")
  const coolOff = r.duration(t.coolOffHours, "the wait for looser changes", HOUR, MAX_COOL_OFF)
  return {
    blockList: t.list === "block",
    tokens,
    noWithdrawals: t.onlyTrade,
    auto: t.mode === "auto-up-to",
    autoMaxUsd: autoMax,
    coolOffSecs: coolOff,
    sizeUsd: r.dollars(t.sizeUsd, "the position size"),
    sizeBps: r.percent(t.sizePercent, "the position size"),
    riskBps,
    winsGrow: t.winsGrow,
    bankUsd: bank,
    exposureBps: r.percent(t.exposurePercent, "the most in positions"),
    maxPositions,
    noAdds: t.noAdds,
    slippageBps,
    dayLossUsd: r.dollars(t.dayLossUsd, "the daily loss limit"),
    dayLossBps: r.percent(t.dayLossPercent, "the daily loss limit"),
    dayStartSecs: Number(dayStart),
    streakLosses,
    streakPauseSecs: streakPause,
    reentrySecs: r.duration(t.reentryMinutes, "the wait before buying a token again", 60n),
    reentrySameDay: t.reentryNextDay,
    drawdownBps: r.percent(t.drawdownPercent, "the stop below the high", 100, false),
    restart: BigInt(t.restart || "0"),
    lateBps: r.percent(t.latePercent, "the late-entry filter", 10_000),
    minLiquidityUsd: r.dollars(t.minLiquidityUsd, "the smallest pool"),
    stopBps,
    stopRangeTenths: stopRange,
    breakevenBps: r.percent(t.breakevenPercent, "the break-even stop", 10_000),
    trailStartBps: trailStart,
    trailBps,
    timeStopSecs: timeStop,
    timeStopGainBps: timeGain,
    flatSecs: flat,
    flatBandBps: flatBand,
    maxHoldSecs: r.duration(t.maxHoldDays, "the longest hold", DAY),
    drainBps: r.percent(t.drainPercent, "the pool-drain stop", 100, false),
  }
}
