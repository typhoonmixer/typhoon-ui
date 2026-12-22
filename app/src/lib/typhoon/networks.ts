// What the Guardrails page can offer on each network: known tokens, and the DeFi protocols
// (their STRK20 adapters) the owner may allow. Mainnet's come from the SDK (`protocolsFor`).
//
// Starknet Sepolia has no public deployments of these protocols, so the only ones there are those
// the end-to-end test deploys next to its own STRK20 pool: e2e/sepolia/run.ts ("adapters" and
// "tokens" steps), saved in e2e/sepolia/.state/deployment.json. They are offered only while the app
// points at that deployment's registry (E2E_SEPOLIA.registry, i.e. app/.env or deployments.ts).
// After `npm run e2e -- --fresh-deployment` every address below changes: copy the new ones.

import { MAINNET, VESU_MARKETS, protocolsFor, type Protocol } from "./core/index.ts"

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

const isE2e = (chainId: string, registry: string): boolean => {
  if (chainId !== "SN_SEPOLIA") return false
  try {
    return BigInt(registry) === E2E_SEPOLIA.registry
  } catch {
    return false
  }
}

/** Tokens the page can offer by name on this network. Empty: the owner pastes an address. */
export function knownTokens(chainId: string, registry: string): readonly KnownToken[] {
  if (chainId === "SN_MAIN") return MAINNET_TOKENS
  return isE2e(chainId, registry) ? SEPOLIA_TOKENS : []
}

/** The token on this network with this address, if the page knows it by name. */
export function findKnownToken(chainId: string, registry: string, address: string): KnownToken | undefined {
  try {
    const a = BigInt(address.trim())
    return knownTokens(chainId, registry).find((t) => t.address === a)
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
    return [...SEPOLIA_TOKENS, ...MAINNET_TOKENS].find((t) => t.address === a)?.symbol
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
