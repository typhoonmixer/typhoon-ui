import assert from "node:assert/strict"
import { test } from "node:test"
import { hash } from "starknet"
import { savedGuardrailsFor } from "../src/lib/typhoon/receipts.ts"

const REGISTRY = 0x2e6n
const OWNER = 0xe1e1n
const VAULT = 0x7a01n
const OTHER_VAULT = 0x7a02n
const hex = (x: bigint) => `0x${x.toString(16)}`
const event = (from: bigint, name: string, ...keys: bigint[]) => ({
  from_address: hex(from),
  keys: [hash.getSelectorFromName(name), ...keys.map(hex)],
})

test("a guardrails save counts only when the registry stored it for this vault", () => {
  const saved = (events: ReturnType<typeof event>[]) =>
    savedGuardrailsFor(events, REGISTRY, VAULT)
  assert.equal(saved([event(REGISTRY, "GuardrailsUpdated", VAULT)]), true)
  // The owner's other vault: nothing changed for this one.
  assert.equal(saved([event(REGISTRY, "GuardrailsUpdated", OTHER_VAULT)]), false)
  // The old event shape (owner wallet, then the vault).
  assert.equal(saved([event(REGISTRY, "GuardrailsUpdated", OWNER, VAULT)]), false)
  // Same event name from another contract.
  assert.equal(saved([event(0x666n, "GuardrailsUpdated", VAULT)]), false)
  // Another registry event.
  assert.equal(saved([event(REGISTRY, "VaultCreated", OWNER, VAULT)]), false)
  assert.equal(saved([]), false)
})
