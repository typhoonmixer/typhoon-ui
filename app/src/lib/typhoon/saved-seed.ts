import type { KeySeed } from "./core/keys.ts"

// The connect signature (its r and s: every key of the owner's agents is derived from it), kept in
// the browser per wallet, chain and registry so a reload re-derives every key without signing.
// Stored as exact hex and read back exactly: the same (r, s) gives the same keys.

export const SEED_PREFIX = "typhoon.seed."

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">

const padded = (a: bigint): string => "0x" + a.toString(16).padStart(64, "0")

export function seedStorageKey(chain: string, owner: bigint): string {
  return SEED_PREFIX + chain + "." + padded(owner)
}

/** The signature saved for `owner` on `chain` under `registry`, or nothing (an unusable entry is removed). */
export function readSeed(store: Store, chain: string, registry: string, owner: bigint): KeySeed | undefined {
  const key = seedStorageKey(chain, owner)
  const raw = store.getItem(key)
  if (raw === null) return undefined
  try {
    const saved = JSON.parse(raw)
    if (
      saved?.v !== 1 ||
      saved.owner !== padded(owner) ||
      BigInt(saved.registry) !== BigInt(registry) ||
      typeof saved.r !== "string" ||
      typeof saved.s !== "string"
    )
      throw new Error("unusable")
    const r = BigInt(saved.r)
    const s = BigInt(saved.s)
    if (r <= 0n || s <= 0n) throw new Error("unusable")
    return { r, s }
  } catch {
    store.removeItem(key)
    return undefined
  }
}

export function writeSeed(store: Store, chain: string, registry: string, owner: bigint, seed: KeySeed): void {
  store.setItem(
    seedStorageKey(chain, owner),
    JSON.stringify({
      v: 1,
      owner: padded(owner),
      registry: "0x" + BigInt(registry).toString(16),
      r: "0x" + seed.r.toString(16),
      s: "0x" + seed.s.toString(16),
    })
  )
}
