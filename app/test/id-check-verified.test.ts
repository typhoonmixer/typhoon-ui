// The remembered Laso ID check: per (vault, service wallet) in this browser, and done automatically
// once the service wallet has paid Laso.
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

import {
  ID_CHECK_STORAGE_PREFIX,
  type IdCheckStorage,
  clearLasoIdVerified,
  hasLasoPaymentHistory,
  idCheckStorageKey,
  isLasoIdVerified,
  markLasoIdVerified,
  normalizeIdCheckAddress,
  resolveLasoIdVerified,
  subscribeLasoIdVerified,
} from "../src/lib/typhoon/id-check-storage.ts"

function memoryStorage(): IdCheckStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const VAULT = 0x048d0b929abcn
const VAULT_PADDED = "0x" + VAULT.toString(16).padStart(64, "0")
const SUBS = "0xAbCdEf0123456789AbCdEf0123456789AbCdEf01"
const BANK = "0x1111111111111111111111111111111111111111"

test("addresses are normalized regardless of case, 0x, padding and type", () => {
  assert.equal(normalizeIdCheckAddress("0x0ABC"), "abc")
  assert.equal(normalizeIdCheckAddress("abc"), "abc")
  assert.equal(normalizeIdCheckAddress(" 0xABC "), "abc")
  assert.equal(normalizeIdCheckAddress(0xabcn), "abc")
  assert.equal(normalizeIdCheckAddress(VAULT_PADDED.toUpperCase().replace("0X", "0x")), VAULT.toString(16))
  assert.equal(normalizeIdCheckAddress("0x0000"), "0")
  assert.equal(normalizeIdCheckAddress(undefined), undefined)
  assert.equal(normalizeIdCheckAddress(""), undefined)
  assert.equal(normalizeIdCheckAddress("0xzz"), undefined)
  assert.equal(idCheckStorageKey(VAULT, SUBS), idCheckStorageKey(VAULT_PADDED.toUpperCase().replace("0X", "0x"), SUBS.toLowerCase()))
  assert.ok(idCheckStorageKey(VAULT, SUBS)!.startsWith(ID_CHECK_STORAGE_PREFIX))
  assert.equal(idCheckStorageKey(undefined, SUBS), undefined)
})

test("marking verified persists for the same vault and service wallet only", () => {
  const s = memoryStorage()
  const otherVault = 0x1234n
  assert.equal(isLasoIdVerified(VAULT, SUBS, s), false)
  markLasoIdVerified(VAULT, SUBS, s)
  assert.equal(isLasoIdVerified(VAULT, SUBS, s), true)
  // Same pair written differently still matches.
  assert.equal(isLasoIdVerified(VAULT_PADDED, SUBS.toLowerCase(), s), true)
  assert.equal(isLasoIdVerified("0x" + VAULT.toString(16).toUpperCase(), "0x00" + SUBS.slice(2), s), true)
  // Other service wallet of the same vault, and the same wallet under another vault, stay unverified.
  assert.equal(isLasoIdVerified(VAULT, BANK, s), false)
  assert.equal(isLasoIdVerified(otherVault, SUBS, s), false)
  assert.equal(s.map.size, 1)
})

test("clearing forgets the remembered ID check", () => {
  const s = memoryStorage()
  markLasoIdVerified(VAULT, BANK, s)
  markLasoIdVerified(VAULT, SUBS, s)
  clearLasoIdVerified(VAULT_PADDED, BANK.toUpperCase().replace("0X", "0x"), s)
  assert.equal(isLasoIdVerified(VAULT, BANK, s), false)
  assert.equal(isLasoIdVerified(VAULT, SUBS, s), true)
  clearLasoIdVerified(VAULT, SUBS, s)
  assert.equal(s.map.size, 0)
})

test("missing or invalid addresses never read or write", () => {
  const s = memoryStorage()
  markLasoIdVerified(undefined, SUBS, s)
  markLasoIdVerified(VAULT, undefined, s)
  markLasoIdVerified(VAULT, "not-an-address", s)
  assert.equal(s.map.size, 0)
  assert.equal(isLasoIdVerified(VAULT, undefined, s), false)
  assert.equal(isLasoIdVerified(undefined, undefined, s), false)
})

test("a service wallet that paid Laso counts as verified, an empty history does not", () => {
  assert.equal(hasLasoPaymentHistory([{ hash: "0x1" }]), true)
  assert.equal(hasLasoPaymentHistory([]), false)
  assert.equal(hasLasoPaymentHistory(undefined), false)
  assert.equal(hasLasoPaymentHistory(null), false)
  assert.equal(resolveLasoIdVerified(false, hasLasoPaymentHistory([])), false)
  assert.equal(resolveLasoIdVerified(false, hasLasoPaymentHistory([{ hash: "0x1" }])), true)
  assert.equal(resolveLasoIdVerified(true, false), true)
  assert.equal(resolveLasoIdVerified(false, undefined), false)
})

test("blocked or missing storage falls back safely to this tab's memory", () => {
  const throwing: IdCheckStorage = {
    getItem() {
      throw new Error("blocked")
    },
    setItem() {
      throw new Error("blocked")
    },
    removeItem() {
      throw new Error("blocked")
    },
  }
  const v = 0xfeedn
  const w = "0x2222222222222222222222222222222222222222"
  assert.equal(isLasoIdVerified(v, w, throwing), false)
  assert.doesNotThrow(() => markLasoIdVerified(v, w, throwing))
  assert.equal(isLasoIdVerified(v, w, throwing), true)
  assert.doesNotThrow(() => clearLasoIdVerified(v, w, throwing))
  assert.equal(isLasoIdVerified(v, w, throwing), false)

  // No localStorage at all (server rendering): the default storage is simply unavailable.
  const v2 = 0xf00dn
  assert.equal(isLasoIdVerified(v2, w), false)
  assert.doesNotThrow(() => markLasoIdVerified(v2, w))
  assert.doesNotThrow(() => clearLasoIdVerified(v2, w))
})

test("changes notify subscribers in this tab", () => {
  const s = memoryStorage()
  let calls = 0
  const off = subscribeLasoIdVerified(() => calls++)
  markLasoIdVerified(0xaaan, SUBS, s)
  clearLasoIdVerified(0xaaan, SUBS, s)
  assert.equal(calls, 2)
  off()
  markLasoIdVerified(0xaaan, SUBS, s)
  assert.equal(calls, 2)
})

test("no em dashes in the ID verified copy and helpers", () => {
  for (const f of [
    "../src/components/typhoon/id-check-callout.tsx",
    "../src/lib/typhoon/id-check-storage.ts",
    "../src/pages/spending.tsx",
    "../src/pages/guardrails.tsx",
  ]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8")
    assert.ok(!src.includes("\u2014"), f)
  }
  const callout = readFileSync(new URL("../src/components/typhoon/id-check-callout.tsx", import.meta.url), "utf8")
  for (const label of ["Show instructions", "Hide instructions"]) assert.ok(callout.includes(label), label)
  const services = readFileSync(new URL("../src/lib/typhoon/core/services.ts", import.meta.url), "utf8")
  for (const label of [
    "Already verified",
    "ID verified",
    "Mark as not verified",
    "Already completed",
    "Setup complete",
    "Mark as not completed",
  ])
    assert.ok(services.includes(label), label)
})
