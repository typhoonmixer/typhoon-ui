import assert from "node:assert/strict"
import { test } from "node:test"
import { decryptAgentName, derivePublicKey } from "../src/lib/typhoon/core/index.ts"
import { FEE_MOVES, createAgentCalls, feeTopUp, fundCalls } from "../src/lib/typhoon/fund.ts"

const E18 = 10n ** 18n
const TOKEN = 0x7001n
const STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn
const VAULT = 0x7a01n
const POOL = 0x9001n
const OWNER_KEY = 0x0e1n
const OWNER = { chainId: "SN_SEPOLIA", ownerPrivateKey: OWNER_KEY, ownerNonce: 0n }

test("one wallet transaction: tokens to the vault, then the vault approves the pool for the same amount", () => {
  const amount = 12n * E18 + E18 / 2n
  const calls = fundCalls({ deposits: [{ token: TOKEN, amount }], vault: VAULT, pool: POOL, ...OWNER })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].entrypoint, "transfer")
  assert.equal(BigInt(calls[0].contractAddress), TOKEN)
  assert.deepEqual((calls[0].calldata as string[]).map(BigInt), [VAULT, amount, 0n])
  assert.equal(BigInt(calls[1].contractAddress), VAULT)
  const inner = (calls[1].calldata as string[]).map(BigInt)
  assert.ok(inner.includes(POOL) && inner.includes(amount), "the vault’s approve names the pool and the amount")
})

test("STRK for the agent's fees rides in the same transaction, approved in the same vault call", () => {
  const calls = fundCalls({
    deposits: [
      { token: TOKEN, amount: E18 },
      { token: STRK, amount: 3n * E18 },
    ],
    vault: VAULT,
    pool: POOL,
    ...OWNER,
  })
  assert.equal(calls.length, 3)
  assert.deepEqual((calls[1].calldata as string[]).map(BigInt), [VAULT, 3n * E18, 0n])
  assert.equal(BigInt(calls[1].contractAddress), STRK)
  assert.equal(calls[2].entrypoint, "execute")
})

test("STRK for the fees only when the vault runs low, then enough for a few moves, in whole STRK", () => {
  const typhoon = 95n * E18 / 10n
  // Holds this transaction's fee and one move's: nothing added (the paymaster pays the pool's fee).
  assert.equal(feeTopUp(2n * typhoon, typhoon), 0n)
  // Holds nothing: this transaction's fee and FEE_MOVES moves, rounded up to whole STRK.
  const need = typhoon + FEE_MOVES * typhoon
  const top = feeTopUp(0n, typhoon)
  assert.equal(top, 48n * E18)
  assert.ok(top >= need && top - need < E18 && top % E18 === 0n)
  // A little short: tops up to this transaction and FEE_MOVES moves.
  assert.equal(feeTopUp(2n * typhoon - 1n, typhoon), 29n * E18)
  // No fees at all: nothing.
  assert.equal(feeTopUp(0n, 0n), 0n)
})

const REGISTRY = 0x4e61n

test("creating an agent: the vault with its keys and its name, no wallet named", () => {
  const calls = createAgentCalls({
    registry: REGISTRY,
    chainId: "SN_SEPOLIA",
    ownerPrivateKey: OWNER_KEY,
    viewingPublicKey: 0x71e1n,
    agentPublicKey: 0xa6e7n,
    name: "Shopper",
  })
  assert.equal(calls.length, 1)
  assert.equal(BigInt(calls[0].contractAddress), REGISTRY)
  assert.equal(calls[0].entrypoint, "create_vault")
  // The new vault's owner public key and its keys, then the owner key's signature (no wallet
  // address anywhere).
  const create = (calls[0].calldata as string[]).map(BigInt)
  // A private agent: no wallet named (owner_address 0).
  assert.deepEqual(create.slice(0, 5), [derivePublicKey(OWNER_KEY), 0n, 0x71e1n, 0xa6e7n, 8n])
  // The name rides along, readable only with the owner key.
  assert.equal(decryptAgentName(OWNER_KEY, create.slice(5, 13)), "Shopper")
  assert.equal(decryptAgentName(0x0e2n, create.slice(5, 13)), undefined)
})

test("a linked agent names the owner's wallet in its creation", () => {
  const WALLET = 0xe1e1n
  const calls = createAgentCalls({
    registry: REGISTRY,
    chainId: "SN_SEPOLIA",
    ownerPrivateKey: OWNER_KEY,
    viewingPublicKey: 1n,
    agentPublicKey: 2n,
    name: "Auditor-friendly",
    ownerAddress: WALLET,
  })
  assert.equal(BigInt((calls[0].calldata as string[])[1]), WALLET)
})
