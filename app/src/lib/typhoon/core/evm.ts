// The agent's service wallets on Base, for real-world payments (Laso; docs/REAL_WORLD_PAYMENTS.md).
//
// One seed from the owner's connect signature (keys.ts), under its own tag, per vault; then one
// wallet per service (services.ts), so the guardrails can tell services apart by destination:
//
//   seed_v = rehash0(poseidon(TYPHOON_LASO_SEED:V1, r, s [, v]))     (v left out for vault 0)
//   w_k    = rehash0(poseidon(TYPHOON_LASO_WALLET:V1, seed_v, k))    (k: the service's kind)
//   0xW_k  = keccak256(secp256k1_pub(w_k))[12:]                       (EIP-55 cased)
//
// A Poseidon output is a felt (< 2^252), below secp256k1's order, so any nonzero one is a valid
// Ethereum key: it is rehashed only in the (never seen) case it is 0. The seed is never derived
// from the viewing key or the agent key, so neither reveals it, and it reveals neither. The setup
// file carries seed_v as TYPHOON_LASO_SEED; the skill's scripts/evm.js derives w_k the same way,
// so turning a service on needs no new setup file.
import { secp256k1 } from "@noble/curves/secp256k1"
import { keccak_256 } from "@noble/hashes/sha3"
import { shortString } from "starknet"
import { poseidon } from "./crypto.ts"
import type { KeySeed } from "./keys.ts"

const ss = (s: string): bigint => BigInt(shortString.encodeShortString(s))

export const LASO_SEED_TAG = ss("TYPHOON_LASO_SEED:V1")
export const LASO_WALLET_TAG = ss("TYPHOON_LASO_WALLET:V1")

/** The seed's felts as keys.ts hashes them: [r, s], then the vault index for any vault but 0. */
function seedFelts(seed: KeySeed): bigint[] {
  const v = seed.vaultIndex ?? 0n
  return v === 0n ? [seed.r, seed.s] : [seed.r, seed.s, v]
}

const nonZero = (k: bigint): bigint => {
  while (k === 0n) k = poseidon([k])
  return k
}

/** The vault's Laso seed (secret): every service wallet's key is derived from it. */
export function lasoSeedFromSeed(seed: KeySeed): bigint {
  return nonZero(poseidon([LASO_SEED_TAG, ...seedFelts(seed)]))
}

/** The key (secret) of the agent's wallet for service `kind`: it spends the USDC bridged there. */
export function serviceWalletKey(lasoSeed: bigint, kind: number): bigint {
  return nonZero(poseidon([LASO_WALLET_TAG, lasoSeed, BigInt(kind)]))
}

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")

/** EIP-55: the casing wallets, explorers and Sign-In with Ethereum expect. */
export function checksumAddress(address: string): string {
  const lower = address.toLowerCase().replace(/^0x/, "")
  if (!/^[0-9a-f]{40}$/.test(lower)) throw new Error(`not an EVM address: ${address}`)
  const hash = toHex(keccak_256(new TextEncoder().encode(lower)))
  let out = "0x"
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i]
  return out
}

/** A wallet's address on Base (any EVM chain) for a key. */
export function evmAddressOfKey(key: bigint): string {
  const pub = secp256k1.getPublicKey(key.toString(16).padStart(64, "0"), false)
  return checksumAddress(toHex(keccak_256(pub.slice(1)).slice(12)))
}

/** The agent's wallet for service `kind`, from the vault's Laso seed. */
export function serviceWalletAddress(lasoSeed: bigint, kind: number): string {
  return evmAddressOfKey(serviceWalletKey(lasoSeed, kind))
}

/** The address as the guardrails store it: a 20-byte number in one felt. */
export const evmAddressFelt = (address: string): bigint => BigInt(address)

// Base mainnet: its USDC, read through a public node that allows browsers (CORS).
export const BASE_CHAIN_ID = 8453
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
export const BASE_PUBLIC_RPC = "https://mainnet.base.org"

/** A wallet's USDC on Base, in base units (6 decimals). */
export async function baseUsdcBalance(address: string, rpc: string = BASE_PUBLIC_RPC): Promise<bigint> {
  const data = "0x70a08231" + BigInt(address).toString(16).padStart(64, "0")
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: BASE_USDC, data }, "latest"] }),
  })
  if (!res.ok) throw new Error(`Base node answered ${res.status}`)
  const json = (await res.json()) as { result?: string; error?: { message?: string } }
  if (json.error || !json.result) throw new Error(json.error?.message ?? "no answer from the Base node")
  return BigInt(json.result === "0x" ? 0 : json.result)
}
