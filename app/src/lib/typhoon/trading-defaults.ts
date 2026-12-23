import { tradingTokens } from "./networks.ts"
import type { TradingDraft } from "./trading.ts"

export interface TokenDefaults {
  allow: string[]
  block: string[]
  source: "volume" | "snapshot" | "manual"
}

// Only Typhoon's named mainnet tokens are eligible. Never add an address supplied by a feed.
const candidates = tradingTokens("SN_MAIN", "")
const hex = (address: bigint) => `0x${address.toString(16).padStart(64, "0")}`

// AVNU Starknet 24h trading volume, 23 Dec 2026. Used if live rankings are unavailable.
// Native USDC is displayed as the fourth, fixed token. It can never be a buy target.
const snapshot = (symbols: string[]) =>
  symbols.map((symbol) => hex(candidates.find((t) => t.symbol === symbol)!.address))

export const manualDefaults: TokenDefaults = { allow: [], block: [], source: "manual" }

export function rankTradingTokens(rows: unknown): TokenDefaults {
  const volume = new Map<bigint, number>()
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!Array.isArray(row)) continue
      const [address, usd] = row
      if (typeof address !== "string" || !/^0x[\da-f]{1,64}$/i.test(address)) continue
      if (typeof usd === "number" && Number.isFinite(usd) && usd >= 0) volume.set(BigInt(address), usd)
    }
  }
  // Missing volume is unknown. A reported zero is eligible for the lowest-volume list.
  const ranked = candidates.filter((t) => volume.has(t.address))
    .sort((a, b) => volume.get(a.address)! - volume.get(b.address)!)
  if (ranked.length < 7 || volume.get(ranked[ranked.length - 3].address) === 0) {
    return {
      allow: snapshot(["STRK", "ETH", "USDC.e"]),
      block: snapshot(["dreams", "LBTC", "mRe7BTC", "mRe7YIELD"]),
      source: "snapshot",
    }
  }
  return {
    allow: ranked.slice(-3).reverse().map((t) => hex(t.address)),
    block: ranked.slice(0, 4).map((t) => hex(t.address)),
    source: "volume",
  }
}

export async function loadTradingDefaults(signal: AbortSignal): Promise<TokenDefaults> {
  try {
    const res = await fetch("/api/token-volumes", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      credentials: "omit",
    })
    if (res.ok) return rankTradingTokens(await res.json())
  } catch {
    // The editor remains usable offline or if the market service times out.
  }
  return rankTradingTokens([])
}

// Only the active list goes into tradingDraftToRules. Never invert a user's choices when switching.
export function selectTokenList(draft: TradingDraft, mode: TradingDraft["list"], defaults: TokenDefaults) {
  if (draft.list === mode) return
  const previous = draft.tokens
  draft.tokens = draft.otherTokens ?? [...defaults[mode]]
  draft.otherTokens = previous
  draft.list = mode
}
