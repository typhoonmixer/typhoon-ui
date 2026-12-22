import assert from "node:assert/strict"
import { test } from "node:test"
import { hash } from "starknet"
import { classify, spentBetween } from "../src/lib/typhoon/history.ts"

const POOL = 0x7027n
const ADAPTER = 0x3fden
const USD = 0x435an
const BTC = 0x22dfn
const STRK_FEE = 0x4718n
const hex = (x: bigint | string) => (typeof x === "string" ? x : `0x${x.toString(16)}`)
const ev = (from: bigint, ...keys: (bigint | string)[]) => ({ from_address: hex(from), keys: keys.map(hex) })
const WITHDRAWAL = hash.getSelectorFromName("Withdrawal")
const OPEN_NOTE = hash.getSelectorFromName("OpenNoteCreated")

test("amounts are the change in running totals, and a new window counts from zero", () => {
  const a = { lastBlock: 10n, txCount: 1, spent: [{ token: USD, amount: 40n }] }
  const b = { lastBlock: 20n, txCount: 2, spent: [{ token: USD, amount: 65n }, { token: BTC, amount: 0n }] }
  const c = { lastBlock: 90n, txCount: 1, spent: [{ token: USD, amount: 5n }] }
  assert.deepEqual(spentBetween(undefined, a), [{ token: USD, amount: 40n }])
  assert.deepEqual(spentBetween(a, b), [{ token: USD, amount: 25n }])
  assert.deepEqual(spentBetween(b, c), [{ token: USD, amount: 5n }])
})

test("a withdrawal to a known adapter is app use, to another address a wallet payment, none a private payment", () => {
  const adapters = new Set([ADAPTER])
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, ADAPTER, USD), ev(POOL, OPEN_NOTE, BTC, 1n)] }, POOL, adapters), {
    kind: "app",
    adapter: ADAPTER,
    back: [BTC],
  })
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, 0x447fn, USD)] }, POOL, adapters), { kind: "wallet", to: 0x447fn, back: [] })
  assert.deepEqual(classify({ events: [ev(POOL, OPEN_NOTE, USD, 1n), ev(0x99n, WITHDRAWAL, 0x1n)] }, POOL, adapters), {
    kind: "private",
    back: [],
  })
})

test("Typhoon's fee (a Withdrawal to the registry) never makes a payment look like a withdrawal", () => {
  const adapters = new Set([ADAPTER])
  const REGISTRY = 0x107c33n
  const fees = new Set([REGISTRY])
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, REGISTRY, STRK_FEE)] }, POOL, adapters, fees), { kind: "private", back: [] })
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, REGISTRY, STRK_FEE), ev(POOL, WITHDRAWAL, 0x447fn, USD)] }, POOL, adapters, fees), {
    kind: "wallet",
    to: 0x447fn,
    back: [],
  })
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, REGISTRY, STRK_FEE), ev(POOL, WITHDRAWAL, ADAPTER, USD)] }, POOL, adapters, fees).kind, "app")
})

test("a bridge out's reservation (USDC withdrawn to the registry) is the bridge's, not a private payment", () => {
  const REGISTRY = 0x107c33n
  const BRIDGE = 0xb41dn
  const USDC = 0x3306n
  const fees = new Set([REGISTRY])
  const bridge = { feeToken: STRK_FEE, adapter: BRIDGE }
  assert.deepEqual(
    classify({ events: [ev(POOL, WITHDRAWAL, REGISTRY, STRK_FEE), ev(POOL, WITHDRAWAL, REGISTRY, USDC)] }, POOL, new Set(), fees, bridge),
    { kind: "app", adapter: BRIDGE, back: [] }
  )
  // The fee alone stays a private payment.
  assert.deepEqual(classify({ events: [ev(POOL, WITHDRAWAL, REGISTRY, STRK_FEE)] }, POOL, new Set(), fees, bridge), { kind: "private", back: [] })
})
