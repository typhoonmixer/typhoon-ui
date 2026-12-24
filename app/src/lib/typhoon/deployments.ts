// Built-in Typhoon deployments, keyed by the wallet's chain.
// VITE_REGISTRY / VITE_POOL apply to the chain named by VITE_CHAIN_ID and override the built-in addresses.
// The RPC URL is a public fallback read node, built in per chain and never shown in the UI. There is
// no VITE_RPC_URL: every VITE_* value is compiled into the public JavaScript bundle, so a private
// node's API key there would be readable by every visitor.

export type ChainId = "SN_SEPOLIA" | "SN_MAIN"

/** Resolved addresses and optional fallback RPC for the active chain. */
export interface NetworkConfig {
  chainId: string
  registry: string
  pool: string
  /** Public fallback read RPC for this chain (PUBLIC_RPC). Never displayed. */
  rpcUrl: string
}

/** @deprecated kept so a leftover localStorage key can be cleared. */
export const SETTINGS_KEY = "typhoon.settings"

export const HEX_CHAIN_ID: Record<ChainId, string> = {
  SN_SEPOLIA: "0x534e5f5345504f4c4941",
  SN_MAIN: "0x534e5f4d41494e",
}

// Each registry must be a deployment of the current contracts (contracts/scripts/deploy.ts): the
// agent's skill reads views an older registry lacks (the brake on agents, a scheduled update) and
// refuses one without them.
export const DEPLOYMENTS: Record<
  ChainId,
  { registry: string; pool: string } | null
> = {
  SN_SEPOLIA: {
    // The owner's wallet pays Typhoon's 9.5 STRK fee for each new agent (pay_creation_fee) (2026-12-14).
    // Previous: 0x4546ed2111aeb9f35bf360518e75c5ac0ef26bc30b3d72ce071890cf0003c0d (no STRK price feed); before it 0x15d76ec7f7702a1e1719970ed6a5f156914e93f4917caaeb87ea952744e408c.
    registry:
      "0x7c20a0ac1afc55aebc3a8fd983b03dac6b99d70b20f3a8b572af97cf9c8e8c6",
    pool: "0x7027c51a213cf75e931c3bb99f8c2a9e0ed9d7831c0d47823f374e857dd2193",
  },
  SN_MAIN: {
    // Starknet mainnet deployment (2026-12-21).
    registry:
      "0x48d0b9295b8812fa352e3405d77eb5c69dfab1fcf8e68e857828a2c8f5b139d",
    pool: "0x40337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a",
  },
}

const LEGACY_KEY = SETTINGS_KEY

export function forgetLegacySettings(): void {
  try {
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    // Ignore missing window / blocked storage.
  }
}

function strip0x(hex: string): string {
  return hex.toLowerCase().replace(/^0x/, "").replace(/^0+/, "") || "0"
}

function decodeAsciiHex(hex: string): string {
  const padded = hex.length % 2 ? `0${hex}` : hex
  return padded
    .match(/.{2}/g)!
    .map((b) => String.fromCharCode(Number.parseInt(b, 16)))
    .join("")
}

function asName(raw: string): ChainId | "" {
  const n = raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "_")
  if (n === "SN_SEPOLIA" || n === "SEPOLIA" || n === "STARKNET_SEPOLIA")
    return "SN_SEPOLIA"
  if (
    n === "SN_MAIN" ||
    n === "SN_MAINNET" ||
    n === "MAINNET" ||
    n === "MAIN" ||
    n === "STARKNET_MAIN" ||
    n === "STARKNET_MAINNET"
  ) {
    return "SN_MAIN"
  }
  return ""
}

/** Normalize a wallet/hex/name chain id to SN_SEPOLIA, SN_MAIN, or the original token. */
export function normalizeChainId(
  raw: string | number | bigint | undefined | null
): string {
  if (raw === undefined || raw === null || raw === "") return ""
  const s =
    typeof raw === "bigint" || typeof raw === "number"
      ? `0x${BigInt(raw).toString(16)}`
      : String(raw).trim()
  if (!s) return ""
  const named = asName(s)
  if (named) return named
  const hexBody = /^0x[0-9a-f]+$/i.test(s)
    ? strip0x(s)
    : /^[0-9]+$/.test(s)
      ? BigInt(s).toString(16).replace(/^0+/, "") || "0"
      : ""
  if (hexBody) {
    if (hexBody === strip0x(HEX_CHAIN_ID.SN_SEPOLIA)) return "SN_SEPOLIA"
    if (hexBody === strip0x(HEX_CHAIN_ID.SN_MAIN)) return "SN_MAIN"
    try {
      const decoded = asName(decodeAsciiHex(hexBody))
      if (decoded) return decoded
    } catch {
      // Not an ASCII chain name.
    }
    return `0x${hexBody}`
  }
  return s.toUpperCase()
}

export function hexChainId(chainId: string): string {
  const id = normalizeChainId(chainId)
  if (id === "SN_SEPOLIA" || id === "SN_MAIN") return HEX_CHAIN_ID[id]
  if (/^0x[0-9a-f]+$/i.test(chainId)) return chainId
  return `0x${[...chainId].map((c) => c.charCodeAt(0).toString(16)).join("")}`
}

export function chainLabel(chainId: string): string {
  const id = normalizeChainId(chainId)
  if (id === "SN_SEPOLIA") return "STARKNET SEPOLIA"
  if (id === "SN_MAIN") return "STARKNET MAINNET"
  return id || "UNKNOWN NETWORK"
}

/** The network in plain words for people: "Starknet Sepolia (test network)". */
export function networkName(chainId: string): string {
  const id = normalizeChainId(chainId)
  if (id === "SN_SEPOLIA") return "Starknet Sepolia (test network)"
  if (id === "SN_MAIN") return "Starknet"
  if (chainId === "BNB_TESTNET") return "BNB Chain (test network)"
  return "an unsupported network"
}

/**
 * Public Starknet JSON-RPC 0.10 nodes, by chain: the app's fallback read node and the agent setup
 * file's TYPHOON_RPC_URL. They serve storage proofs (starknet_getStorageProof) at the proving block
 * (latest - 10), which the agent's prover needs; publicnode.com serves them only at latest. zan limits
 * bursts: the skill retries refused reads and paces its prover through a local relay.
 */
export const PUBLIC_RPC: Record<ChainId, string> = {
  SN_MAIN: "https://api.zan.top/public/starknet-mainnet/rpc/v0_10",
  SN_SEPOLIA: "https://api.zan.top/public/starknet-sepolia/rpc/v0_10",
}

export function builtinDeployment(chainId: string): NetworkConfig | null {
  const id = normalizeChainId(chainId)
  if (id !== "SN_SEPOLIA" && id !== "SN_MAIN") return null
  const d = DEPLOYMENTS[id]
  if (!d) return null
  return { chainId: id, registry: d.registry, pool: d.pool, rpcUrl: PUBLIC_RPC[id] }
}

/**
 * The VITE_* settings the app reads, each named statically. Vite compiles only the values the code
 * names into the bundle; a dynamic lookup on the env object would compile in every VITE_* variable
 * of the build environment, secrets included. Outside Vite (node tests) there is no env: empty.
 */
function viteEnv(): Record<string, string | undefined> {
  try {
    return {
      VITE_CHAIN_ID: import.meta.env.VITE_CHAIN_ID,
      VITE_REGISTRY: import.meta.env.VITE_REGISTRY,
      VITE_POOL: import.meta.env.VITE_POOL,
      VITE_PROVER_URL: import.meta.env.VITE_PROVER_URL,
      VITE_PAYMASTER_URL: import.meta.env.VITE_PAYMASTER_URL,
      VITE_SCREENING_URL: import.meta.env.VITE_SCREENING_URL,
    }
  } catch {
    return {}
  }
}

function readEnv(name: string): string {
  const v = viteEnv()[name]
  return typeof v === "string" ? v.trim() : ""
}

/** Deployment for a chain, with optional Vite env overrides for the env's chain. */
export function deploymentFor(chainId: string): NetworkConfig | null {
  const id = normalizeChainId(chainId)
  if (!id) return null
  const base = builtinDeployment(id)
  const envChain = normalizeChainId(readEnv("VITE_CHAIN_ID") || "SN_SEPOLIA")
  if (id !== envChain) return base
  const registry = readEnv("VITE_REGISTRY") || base?.registry || ""
  const pool = readEnv("VITE_POOL") || base?.pool || ""
  if (!registry) return null
  return { chainId: id, registry, pool, rpcUrl: appRpcUrl() || (PUBLIC_RPC[id as ChainId] ?? "") }
}

/**
 * The deployed app's own read node for the env's chain: /api/rpc (landing/api/rpc.js) forwards
 * read calls to the private node kept in the server environment. Empty outside a production build.
 */
function appRpcUrl(): string {
  let prod: boolean
  try {
    prod = !!import.meta.env.PROD
  } catch {
    return ""
  }
  if (!prod || typeof location === "undefined") return ""
  return location.origin + "/api/rpc"
}

/** A localhost address is only meaningful in development: production builds ignore it. */
function notLocal(url: string): string {
  if (!url) return ""
  let prod: boolean
  try {
    prod = !!import.meta.env.PROD
  } catch {
    prod = false
  }
  if (!prod) return url
  try {
    const h = new URL(url).hostname
    if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]" || h === "0.0.0.0") return ""
  } catch {
    return ""
  }
  return url
}

/**
 * A proving service for the Funding page's proof (VITE_PROVER_URL): the JSON-RPC
 * `starknet_proveTransaction` StarkWare's service answers, e.g. e2e/sepolia's `npm run prover`.
 * Empty (the default): Typhoon's paymaster proves it (`POST /prove`, through Starkscan).
 */
export function proverUrl(): string {
  return notLocal(readEnv("VITE_PROVER_URL"))
}

/**
 * Typhoon's paymaster (VITE_PAYMASTER_URL, paymaster/ in this repository): it sends the owner's
 * key-signed calls so the wallet never does. Empty: the wallet sends them. A localhost value is
 * ignored in production builds.
 */
export function paymasterUrl(): string {
  return notLocal(readEnv("VITE_PAYMASTER_URL"))
}

/**
 * The STRK20 screening service the agent uses for swaps and loans (VITE_SCREENING_URL), written to
 * the agent's setup file as TYPHOON_SCREENING_URL. Empty: the setup file leaves it commented out.
 */
export function screeningUrl(): string {
  return readEnv("VITE_SCREENING_URL")
}
