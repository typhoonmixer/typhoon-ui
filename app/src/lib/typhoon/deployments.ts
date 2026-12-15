// Built-in Typhoon deployments, keyed by the wallet's chain.
// VITE_REGISTRY / VITE_POOL / VITE_RPC_URL may override the matching VITE_CHAIN_ID (dev only).
// The RPC URL is a fallback read node and is never shown in the UI.

export type ChainId = "SN_SEPOLIA" | "SN_MAIN"

/** Resolved addresses and optional fallback RPC for the active chain. */
export interface NetworkConfig {
  chainId: string
  registry: string
  pool: string
  /** Fallback read RPC for this chain. Never displayed. */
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
    // Deployed 2026-12-15 on StarkWare's mainnet STRK20 pool (contracts/deployments/mainnet.json).
    registry:
      "0x107c33f8e335f9c279d568176276007a0f70bb9b33e1dfa57f2fca75a5d140d",
    pool: "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a",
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
  return "an unsupported network"
}

export function builtinDeployment(chainId: string): NetworkConfig | null {
  const id = normalizeChainId(chainId)
  if (id !== "SN_SEPOLIA" && id !== "SN_MAIN") return null
  const d = DEPLOYMENTS[id]
  if (!d) return null
  return { chainId: id, registry: d.registry, pool: d.pool, rpcUrl: "" }
}

function readEnv(name: string): string {
  try {
    const env = (
      import.meta as ImportMeta & { env?: Record<string, string | undefined> }
    ).env
    const v = env?.[name]
    return typeof v === "string" ? v.trim() : ""
  } catch {
    return ""
  }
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
  const rpcUrl = readEnv("VITE_RPC_URL") || base?.rpcUrl || ""
  if (!registry) return null
  return { chainId: id, registry, pool, rpcUrl }
}

/** Typhoon's production paymaster: used when VITE_PAYMASTER_URL is not set. */
export const DEFAULT_PAYMASTER_URL = "https://typhoon-agentic-paymaster-psi.vercel.app"

/** A localhost address is only meaningful in development: production builds ignore it. */
function notLocal(url: string): string {
  if (!url) return ""
  let prod = false
  try {
    prod = !!(import.meta as ImportMeta & { env?: { PROD?: boolean } }).env?.PROD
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
 * key-signed calls so the wallet never does. Defaults to Typhoon's production paymaster, so the
 * built site and the agent's setup file carry it without any env var; VITE_PAYMASTER_URL overrides
 * it (a localhost value is ignored in production builds).
 */
export function paymasterUrl(): string {
  return notLocal(readEnv("VITE_PAYMASTER_URL")) || DEFAULT_PAYMASTER_URL
}

/**
 * The STRK20 screening service the agent uses for swaps and loans (VITE_SCREENING_URL), written to
 * the agent's setup file as TYPHOON_SCREENING_URL. Empty: the setup file leaves it commented out.
 */
export function screeningUrl(): string {
  return readEnv("VITE_SCREENING_URL")
}
