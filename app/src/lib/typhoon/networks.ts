// What the Guardrails page can offer on each network: known tokens, and the DeFi protocols
// (their STRK20 adapters) the owner may allow. Mainnet's come from the SDK (`protocolsFor`).
//
// Starknet Sepolia has no public deployments of these protocols, so the only ones there are those
// the end-to-end test deploys next to its own STRK20 pool: e2e/sepolia/run.ts ("adapters" and
// "tokens" steps), saved in e2e/sepolia/.state/deployment.json. They are offered only while the app
// points at that deployment's registry (E2E_SEPOLIA.registry, i.e. app/.env or deployments.ts).
// After `npm run e2e -- --fresh-deployment` every address below changes: copy the new ones.

import { MAINNET, VESU_MARKETS, protocolsFor, type Protocol } from "./core/index.ts"
import { BNB_TESTNET } from "../network-choice.ts"
import bnbDeployment from "../bnb-testnet.json" with { type: "json" }

export interface KnownToken {
  symbol: string
  /** A plain description for the picker ("Test USD"); the symbol alone when there is none. */
  name?: string
  address: bigint
  /**
   * Only when it is certain from the token's own source. Without it the app reads `decimals()` from
   * the token on-chain when it is needed (see `resolveDecimals` in the store). The owner is never
   * asked for it.
   */
  decimals?: number
  /** What the token is, in plain words, when it is not an ordinary one. */
  kind?: "receipt"
}

/** A protocol this network does not have, with the plain reason. */
export interface UnavailableProtocol {
  id: string
  name: string
  note: string
}

export const E2E_SEPOLIA = {
  registry: 0x7c20a0ac1afc55aebc3a8fd983b03dac6b99d70b20f3a8b572af97cf9c8e8c6n, // previous: 0x04546ed2…003c0d
  pool: 0x07027c51a213cf75e931c3bb99f8c2a9e0ed9d7831c0d47823f374e857dd2193n,
  tokens: {
    // OpenZeppelin ERC-20 with DefaultConfig: 18 decimals (e2e/sepolia/contracts/src/lib.cairo).
    tUSD: 0x0435a116cb38a8fb7430cf9490dac5f7c356a6e5c5f6a399eb69d0c63c3047e8n,
    tBTC: 0x022dfed7535d063db99aa4bfe3dd851f0d69efe60593d79c6c617533d184cd5fn,
    // LendingVault: an ERC-4626 vault over tUSD (the receipt token of the test "lending").
    tvUSD: 0x0754d630798af823cb5829956c50fa7fbb4cfde3a6fa6c624351a6e59d8fd161n,
  },
  adapters: {
    ekubo: 0x03fde8da899f03edf41267a579d41e0f2135d2657afefc8b3ca3bc33b76aeeccn,
    vesu: 0x073d3b396b15e0b67d06acbbc6aa9a51ef8b09224fe9e42ef2632bbe1cebd79an,
    shadow: 0x04a491871b180f19f02f9e39d8a35efaf84bff49a892d2d6fa26e4c05d7c7d54n,
  },
} as const

const T = E2E_SEPOLIA.tokens

const SEPOLIA_TOKENS: readonly KnownToken[] = [
  { symbol: "tUSD", name: "Test USD", address: T.tUSD, decimals: 18 },
  { symbol: "tBTC", name: "Test BTC", address: T.tBTC, decimals: 18 },
  // Starknet's STRK token (same address on Sepolia and mainnet; core/keys.ts STRK_TOKEN).
  { symbol: "STRK", name: "Starknet Token", address: 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn, decimals: 18 },
  // An ERC-4626 vault over tUSD (LendingVault, e2e/sepolia/run.ts L240): its decimals are not set
  // in this repo's sources, so they are read from the token when needed.
  { symbol: "tvUSD", name: "Test USD you lent out", address: T.tvUSD, kind: "receipt" },
]

/**
 * What the page shows for each protocol, in plain words (the SDK's names and descriptions are
 * written for developers). Keyed by the protocol's id in sdk/src/protocols.ts.
 */
const PLAIN_PROTOCOLS: Record<string, { name: string; description: string }> = {
  avnu: { name: "Swap tokens (AVNU)", description: "Swap one token for another at the best price AVNU finds." },
  ekubo: { name: "Swap tokens (Ekubo)", description: "Swap one token for another on Ekubo." },
  endur: { name: "Stake STRK (Endur)", description: "Stake STRK to earn staking rewards." },
  vesu: { name: "Lend tokens (Vesu)", description: "Lend tokens to earn interest, and take them back." },
  "bridge-out": { name: "Send USDC to another chain", description: "Send USDC to Ethereum, Base, Arbitrum, Optimism or Polygon." },
  "bridge-in": { name: "Receive USDC from another chain", description: "Receive USDC sent from Ethereum, Base, Arbitrum, Optimism or Polygon." },
  shadow: { name: "Use other apps privately", description: "Use other Starknet apps, kept private." },
}

/** The protocol as the page shows it: plain name and description when we have them. */
function plain<P extends Protocol>(p: P): P {
  const x = PLAIN_PROTOCOLS[p.id]
  return x ? { ...p, ...x } : p
}

/** A protocol plus the tokens it moves, so the page can say which ones need a limit. */
export interface NetworkProtocol extends Protocol {
  /** Tokens this protocol takes in and gives back (each needs a rule in the guardrails). */
  tokens: bigint[]
}

/** Starknet's STRK token (same address on Sepolia and mainnet). */
const SEPOLIA_STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn

/** On the test network, what each protocol does there (Ekubo's test pools; a test lending vault for Vesu). */
const SEPOLIA_PLAIN: Record<string, { name?: string; description: string }> = {
  ekubo: { description: "Swap STRK for test USD, or test USD for test BTC, on Ekubo's test network." },
  vesu: { name: "Lend tokens (Vesu test vault)", description: "Lend test USD to a test lending vault, and take it back." },
}

const SEPOLIA_PROTOCOLS: readonly NetworkProtocol[] = ([
  {
    id: "ekubo",
    name: "Ekubo swaps",
    description: "swap test USD and test BTC on the test Ekubo pool",
    adapter: E2E_SEPOLIA.adapters.ekubo,
    tokens: [T.tUSD, T.tBTC, SEPOLIA_STRK],
  },
  {
    id: "vesu",
    name: "Vesu lending",
    description: "lend test USD to get tvUSD back, and take it back",
    adapter: E2E_SEPOLIA.adapters.vesu,
    tokens: [T.tUSD, T.tvUSD],
  },
] as NetworkProtocol[]).map((p) => ({ ...plain(p), ...SEPOLIA_PLAIN[p.id] }))

/**
 * Not open to agents yet, on every network: Shadow Accounts (Troves, Opus, SuperVega, ArcX) and
 * OFFMARKET (Polymarket, used privately; it moves money through the Privacy Bridge's adapters,
 * which have no row of their own).
 */
const SOON_IDS: readonly string[] = ["shadow", "bridge-out", "bridge-in"]
const COMING_SOON: readonly UnavailableProtocol[] = [
  { id: "shadow", name: "Use other apps privately", note: "Coming soon: Troves, Opus, SuperVega and ArcX" },
  { id: "offmarket", name: "Use Polymarket privately (OFFMARKET)", note: "Coming soon" },
]

const SEPOLIA_UNAVAILABLE: readonly UnavailableProtocol[] = [
  { id: "avnu", name: PLAIN_PROTOCOLS.avnu.name, note: "Not on the test network" },
  { id: "endur", name: PLAIN_PROTOCOLS.endur.name, note: "Not on the test network" },
  ...COMING_SOON,
]

/**
 * Tokens the owner can pick on mainnet, from the SDK's own constants (MAINNET, VESU_MARKETS in
 * sdk/src/protocols.ts). Their decimals are read from each token on-chain when needed.
 */
const MAINNET_NAMES: Record<string, string> = {
  STRK: "Starknet token",
  USDC: "USD Coin",
  ETH: "Ether",
  USDT: "Tether USD",
  WBTC: "Wrapped Bitcoin",
  xSTRK: "Staked STRK (Endur)",
}
const MAINNET_TOKENS: readonly KnownToken[] = (() => {
  const out: KnownToken[] = [
    { symbol: "STRK", name: MAINNET_NAMES.STRK, address: MAINNET.STRK },
    { symbol: "USDC", name: MAINNET_NAMES.USDC, address: MAINNET.USDC },
    { symbol: "xSTRK", name: MAINNET_NAMES.xSTRK, address: MAINNET.XSTRK, kind: "receipt" },
  ]
  for (const m of VESU_MARKETS) {
    const symbol = m.symbol.slice(1)
    if (!out.some((t) => t.address === m.asset)) out.push({ symbol, name: MAINNET_NAMES[symbol], address: m.asset })
  }
  for (const m of VESU_MARKETS) out.push({ symbol: m.symbol, name: `${m.symbol.slice(1)} you lent on Vesu`, address: m.vToken, kind: "receipt" })
  return out
})()

/**
 * Mainnet tokens with a live Ekubo depth pool against USDC that the list above does not name yet.
 * Their decimals are read from each token on-chain.
 */
const MAINNET_DEPTH_TOKENS: readonly KnownToken[] = [
  { symbol: "dreams", address: 0x04fcaf2a7b4a072fe57c59beee807322d34ed65000d78611c909a46fead07fb1n },
  { symbol: "EKUBO", name: "Ekubo Protocol", address: 0x075afe6402ad5a5c20dd25e10ec3b3986acaa647b77e4ae24b0cbc9a54a27a87n },
  { symbol: "LBTC", name: "Lombard Staked BTC", address: 0x036834a40984312f7f7de8d31e3f6305b325389eaeea5b1c0664b2fb936461a4n },
  { symbol: "mRe7BTC", address: 0x04e4fb1a9ca7e84bae609b9dc0078ad7719e49187ae7e425bb47d131710eddacn },
  { symbol: "mRe7YIELD", address: 0x04be8945e61dc3e19ebadd1579a6bd53b262f51ba89e6f8b0c4bc9a7e3c633fcn },
  { symbol: "USDU", address: 0x02f94539f80158f9a48a7acf3747718dfbec9b6f639e2742c1fb44ae7ab5aa04n },
  { symbol: "USN", address: 0x01e6545cab7ba4ac866768ba5e1bd540893762286ed3fea7f9c02bfa147e135bn },
  { symbol: "ZEC", name: "Zcash", address: 0x05ce53b9b68fb8e9ecab9283a96d97948914733fd6ed8d9a53a276a419497841n },
]

/** The 12 mainnet tokens with a live Ekubo depth pool against USDC. */
export const MAINNET_DEPTH_POOL_TOKENS: readonly { symbol: string; address: bigint }[] = [
  { symbol: "STRK", address: MAINNET.STRK },
  { symbol: "ETH", address: 0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7n },
  { symbol: "USDT", address: 0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8n },
  ...MAINNET_DEPTH_TOKENS.map(({ symbol, address }) => ({ symbol, address })),
  { symbol: "USDC.e", address: 0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8n },
].sort((a, b) => {
  const order = ["STRK", "ETH", "USDT", "dreams", "EKUBO", "LBTC", "mRe7BTC", "mRe7YIELD", "USDC.e", "USDU", "USN", "ZEC"]
  return order.indexOf(a.symbol) - order.indexOf(b.symbol)
})

const isE2e = (chainId: string, registry: string): boolean => {
  if (chainId !== "SN_SEPOLIA") return false
  try {
    return BigInt(registry) === E2E_SEPOLIA.registry
  } catch {
    return false
  }
}

const BNB_NAMES: Record<string, string> = {
  WBNB: "Wrapped BNB (test)",
  USDC: "USD Coin (test)",
  BTC: "Bitcoin (test)",
  ETH: "Ether (test)",
}

/** The tokens of Typhoon's Veil pool on BNB Chain testnet (EVM-next/deployments/bnb/deployment.json). */
export const BNB_TOKENS: readonly KnownToken[] = bnbDeployment.tokens.map((t) => ({
  symbol: t.symbol,
  name: BNB_NAMES[t.symbol],
  address: BigInt(t.address),
  decimals: t.decimals,
}))

/** Tokens the page can offer by name on this network. Empty: the owner pastes an address. */
export function knownTokens(chainId: string, registry: string): readonly KnownToken[] {
  if (chainId === "SN_MAIN") return MAINNET_TOKENS
  if (chainId === BNB_TESTNET) return BNB_TOKENS
  return isE2e(chainId, registry) ? SEPOLIA_TOKENS : []
}

/**
 * The token trades are paid in, and sold back to, on this network: USDC on mainnet and on BNB Chain
 * testnet, tUSD on the Sepolia deployment. Undefined where the page does not know it.
 */
export function quoteToken(chainId: string, registry: string): bigint | undefined {
  if (chainId === "SN_MAIN") return MAINNET.USDC
  if (chainId === BNB_TESTNET) return BNB_TOKENS.find((t) => t.symbol === "USDC")?.address
  return isE2e(chainId, registry) ? T.tUSD : undefined
}

/** Whether an address is this network's quote token (leading zeros and case do not matter). */
export function isQuoteToken(chainId: string, registry: string, address: string | bigint): boolean {
  const quote = quoteToken(chainId, registry)
  if (quote === undefined) return false
  try {
    return BigInt(typeof address === "string" ? address.trim() : address) === quote
  } catch {
    return false
  }
}

/**
 * Tokens the trading rules' "Add a token" offers by name: every known token on this network, plus
 * on mainnet the depth-pool tokens, without the quote token (trades always pay with it and sell
 * back to it, so it is never bought).
 */
export function tradingTokens(chainId: string, registry: string): readonly KnownToken[] {
  const known = knownTokens(chainId, registry)
  const extra =
    chainId === "SN_MAIN"
      ? MAINNET_DEPTH_TOKENS.filter((d) => !known.some((k) => k.address === d.address))
      : []
  return [...known, ...extra].filter((k) => !isQuoteToken(chainId, registry, k.address))
}

/** The token on this network with this address, if the page knows it by name. */
export function findKnownToken(chainId: string, registry: string, address: string): KnownToken | undefined {
  try {
    const a = BigInt(address.trim())
    return (
      knownTokens(chainId, registry).find((t) => t.address === a) ??
      (chainId === "SN_MAIN" ? MAINNET_DEPTH_TOKENS.find((t) => t.address === a) : undefined)
    )
  } catch {
    return undefined
  }
}

/** "tUSD · Test USD", or just the symbol. */
export function tokenTitle(t: Pick<KnownToken, "symbol" | "name">): string {
  return t.name ? `${t.symbol} · ${t.name}` : t.symbol
}

/** The protocols the owner may allow on this network, and the ones it lacks. */
export function networkProtocols(
  chainId: string,
  registry: string
): { available: readonly NetworkProtocol[]; unavailable: readonly UnavailableProtocol[] } {
  if (isE2e(chainId, registry)) return { available: SEPOLIA_PROTOCOLS, unavailable: SEPOLIA_UNAVAILABLE }
  const open = protocolsFor(chainId).filter((p) => !SOON_IDS.includes(p.id))
  return {
    available: open.map((p) => plain({ ...p, tokens: [] })),
    unavailable: open.length > 0 ? COMING_SOON : [],
  }
}

/** Name of a token we know on any network, for the policy preview. */
export function tokenSymbol(address: string): string | undefined {
  try {
    const a = BigInt(address.trim())
    return [...SEPOLIA_TOKENS, ...MAINNET_TOKENS, ...BNB_TOKENS].find((t) => t.address === a)?.symbol
  } catch {
    return undefined
  }
}

/** Name of a protocol adapter we know on any network, for the policy preview. */
export function protocolName(adapter: bigint): string | undefined {
  const p = [...protocolsFor("SN_MAIN"), ...SEPOLIA_PROTOCOLS].find((p) => p.adapter === adapter)
  return p ? plain(p).name : undefined
}

/**
 * The Privacy Bridge's outbound adapter on this network (mainnet only), which real-world payments
 * use to bring USDC to the agent's card wallet on Base. Not offered as an app of its own yet.
 */
export function bridgeOutAdapter(chainId: string): bigint | undefined {
  if (chainId !== "SN_MAIN") return undefined
  return protocolsFor(chainId).find((p) => p.id === "bridge-out")?.adapter
}
