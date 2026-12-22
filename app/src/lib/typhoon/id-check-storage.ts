// Whether the owner has done the one-time Laso ID check for a service wallet. Laso keeps that state
// in each service wallet's own account, which only the agent can open, so the app remembers it in
// this browser, per (vault, service wallet). A service wallet that has already paid Laso on Base has
// passed the check (Laso takes no payment before it), so that is remembered too.
import * as React from "react"

/** The part of the Web Storage API this module uses. */
export interface IdCheckStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export const ID_CHECK_STORAGE_PREFIX = "typhoon.laso-id-verified:"

export type AddressLike = string | bigint | number | null | undefined

/**
 * One address in one form: lower case, without 0x and without leading zeros, so 0x0AB, 0xab and
 * ab are the same address, and a padded Starknet address matches its short form. Undefined when
 * the value is missing or not an address.
 */
export function normalizeIdCheckAddress(value: AddressLike): string | undefined {
  if (value === null || value === undefined) return undefined
  let s: string
  if (typeof value === "bigint" || typeof value === "number") {
    if (typeof value === "number" && !Number.isSafeInteger(value)) return undefined
    if (value < 0) return undefined
    s = BigInt(value).toString(16)
  } else {
    s = value.trim().toLowerCase()
    if (s.startsWith("0x")) s = s.slice(2)
    if (!/^[0-9a-f]+$/.test(s)) return undefined
  }
  return s.replace(/^0+/, "") || "0"
}

/** The storage key of one service wallet of one vault, or undefined if either address is unusable. */
export function idCheckStorageKey(vault: AddressLike, serviceWallet: AddressLike): string | undefined {
  const v = normalizeIdCheckAddress(vault)
  const w = normalizeIdCheckAddress(serviceWallet)
  return v === undefined || w === undefined ? undefined : ID_CHECK_STORAGE_PREFIX + v + ":" + w
}

function browserStorage(): IdCheckStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage
  } catch {
    return undefined
  }
}

// What this tab remembers, and overrides for storage that is blocked (private mode) or full.
const memory = new Map<string, boolean>()
const listeners = new Set<() => void>()

function notify(): void {
  for (const l of [...listeners]) l()
}

/** Subscribe to changes of the remembered ID checks, in this tab or another one. Returns the unsubscribe. */
export function subscribeLasoIdVerified(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(ID_CHECK_STORAGE_PREFIX)) listener()
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function")
    window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function")
      window.removeEventListener("storage", onStorage)
  }
}

/** True when this browser remembers the service wallet's Laso ID check as done. */
export function isLasoIdVerified(vault: AddressLike, serviceWallet: AddressLike, storage?: IdCheckStorage): boolean {
  const key = idCheckStorageKey(vault, serviceWallet)
  if (!key) return false
  const remembered = memory.get(key)
  if (remembered !== undefined) return remembered
  try {
    const raw = (storage ?? browserStorage())?.getItem(key)
    return raw === "1"
  } catch {
    return false
  }
}

/** Remember the service wallet's Laso ID check as done. */
export function markLasoIdVerified(vault: AddressLike, serviceWallet: AddressLike, storage?: IdCheckStorage): void {
  const key = idCheckStorageKey(vault, serviceWallet)
  if (!key) return
  try {
    const s = storage ?? browserStorage()
    if (s) {
      s.setItem(key, "1")
      memory.delete(key)
    } else memory.set(key, true)
  } catch {
    memory.set(key, true)
  }
  notify()
}

/** Forget the remembered ID check (the owner undoes "Already verified"). */
export function clearLasoIdVerified(vault: AddressLike, serviceWallet: AddressLike, storage?: IdCheckStorage): void {
  const key = idCheckStorageKey(vault, serviceWallet)
  if (!key) return
  try {
    const s = storage ?? browserStorage()
    if (s) {
      s.removeItem(key)
      memory.delete(key)
    } else memory.set(key, false)
  } catch {
    memory.set(key, false)
  }
  notify()
}

/** True when the service wallet has paid Laso at least once. */
export function hasLasoPaymentHistory(paidToLaso: readonly unknown[] | null | undefined): boolean {
  return Array.isArray(paidToLaso) && paidToLaso.length > 0
}

/** The ID check counts as done when it is remembered, or when the wallet has paid Laso before. */
export function resolveLasoIdVerified(stored: boolean, hasPaidToLaso: boolean | undefined): boolean {
  return stored || hasPaidToLaso === true
}

/**
 * The remembered ID check of one service wallet, kept in sync across the Real-world pages. When
 * hasPaidToLaso is true, the check is remembered as done, so the other page shows it too.
 */
export function useLasoIdVerified(
  vault: AddressLike,
  serviceWallet: AddressLike,
  hasPaidToLaso?: boolean
): { verified: boolean; stored: boolean; markVerified: () => void; clearVerified: () => void } {
  const key = idCheckStorageKey(vault, serviceWallet)
  const snapshot = React.useCallback(() => isLasoIdVerified(vault, serviceWallet), [vault, serviceWallet])
  const stored = React.useSyncExternalStore(subscribeLasoIdVerified, snapshot, () => false)
  React.useEffect(() => {
    if (hasPaidToLaso === true && key && !stored) markLasoIdVerified(vault, serviceWallet)
  }, [hasPaidToLaso, key, stored, vault, serviceWallet])
  const markVerified = React.useCallback(() => markLasoIdVerified(vault, serviceWallet), [vault, serviceWallet])
  const clearVerified = React.useCallback(() => clearLasoIdVerified(vault, serviceWallet), [vault, serviceWallet])
  return { verified: resolveLasoIdVerified(stored, hasPaidToLaso), stored, markVerified, clearVerified }
}
