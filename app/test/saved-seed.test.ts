// The connect signature saved in the browser must give back exactly the keys the wallet's signature gives,
// so a reload derives the same vault, owner, viewing and agent keys (no funds out of reach).
import assert from "node:assert/strict"
import test from "node:test"
import { agentKeysFromSeed, forVault, ownerKeysFromSeed, viewingKeyFromSeed } from "../src/lib/typhoon/core/keys.ts"
import { readSeed, seedStorageKey, writeSeed } from "../src/lib/typhoon/saved-seed.ts"

function memoryStore() {
  const m = new Map<string, string>()
  return {
    m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
  }
}

const CHAIN = "0x534e5f4d41494e"
const REGISTRY = "0x107c33f8e335f9c279d568176276007a0f70bb9b33e1dfa57f2fca75a5d140d"
const OWNER = 0x0abcdef123n
// Real-looking felt-sized values, including leading zero nibbles and the top of the range.
const SEEDS = [
  { r: 0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcden, s: 0x7ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffn },
  { r: 1n, s: 0x00000000000000000000000000000000000000000000000000000000000002n },
  { r: 0x800000000000011000000000000000000000000000000000000000000000000n - 1n, s: 0x5a5a5an },
]

test("a saved signature reads back exactly and derives the same keys", () => {
  for (const seed of SEEDS) {
    const store = memoryStore()
    writeSeed(store, CHAIN, REGISTRY, OWNER, seed)
    const back = readSeed(store, CHAIN, REGISTRY, OWNER)
    assert.ok(back)
    assert.equal(back.r, seed.r)
    assert.equal(back.s, seed.s)
    for (const i of [0, 1, 7, 4294967295]) {
      assert.deepEqual(ownerKeysFromSeed(forVault(back, i)), ownerKeysFromSeed(forVault(seed, i)))
      assert.equal(viewingKeyFromSeed(forVault(back, i)), viewingKeyFromSeed(forVault(seed, i)))
      for (const a of [0, 1, 99]) assert.deepEqual(agentKeysFromSeed(forVault(back, i), a), agentKeysFromSeed(forVault(seed, i), a))
    }
  }
})

test("a registry given in another form still matches", () => {
  const store = memoryStore()
  writeSeed(store, CHAIN, REGISTRY, OWNER, SEEDS[0])
  const back = readSeed(store, CHAIN, "0x" + BigInt(REGISTRY).toString(16).padStart(64, "0"), OWNER)
  assert.equal(back?.r, SEEDS[0].r)
})

test("another wallet, registry or chain never gets the saved signature", () => {
  const store = memoryStore()
  writeSeed(store, CHAIN, REGISTRY, OWNER, SEEDS[0])
  assert.equal(readSeed(store, CHAIN, REGISTRY, OWNER + 1n), undefined)
  assert.equal(readSeed(store, "0x534e5f5345504f4c4941", REGISTRY, OWNER), undefined)
  assert.equal(readSeed(store, CHAIN, "0x1234", OWNER), undefined)
  // The wrong-registry read drops the entry: the wallet is asked to sign again.
  assert.equal(store.m.has(seedStorageKey(CHAIN, OWNER)), false)
})

test("a corrupt or edited entry is dropped, never used", () => {
  const key = seedStorageKey(CHAIN, OWNER)
  const owner = "0x" + OWNER.toString(16).padStart(64, "0")
  const bad = [
    "not json",
    "null",
    JSON.stringify({ v: 2, owner, registry: REGISTRY, r: "0x1", s: "0x2" }),
    JSON.stringify({ v: 1, owner: "0x1", registry: REGISTRY, r: "0x1", s: "0x2" }),
    JSON.stringify({ v: 1, owner, registry: REGISTRY, r: 1, s: "0x2" }),
    JSON.stringify({ v: 1, owner, registry: REGISTRY, r: "0x0", s: "0x2" }),
    JSON.stringify({ v: 1, owner, registry: REGISTRY, r: "zz", s: "0x2" }),
    JSON.stringify({ v: 1, owner, r: "0x1", s: "0x2" }),
  ]
  for (const raw of bad) {
    const store = memoryStore()
    store.setItem(key, raw)
    assert.equal(readSeed(store, CHAIN, REGISTRY, OWNER), undefined, raw)
    assert.equal(store.m.has(key), false, raw)
  }
})
