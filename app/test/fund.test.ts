import assert from "node:assert/strict"
import { test } from "node:test"
import { decryptAgentName, derivePublicKey } from "../src/lib/typhoon/core/index.ts"
import { FEE_MOVES, createAgentCalls, feeTopUp, depositToAgent, fundVault, registerVault, type VaultProofParams } from "../src/lib/typhoon/fund.ts"

const E18 = 10n ** 18n
const TOKEN = 0x7001n
const STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn
const VAULT = 0x7a01n
const POOL = 0x9001n
const OWNER_KEY = 0x0e1n

test("neither funding nor registration can send tokens or fee top-ups to the vault", async () => {
  let sends = 0
  const params = {
    provider: {
      callContract: async ({ entrypoint }: { entrypoint: string }) =>
        entrypoint === "get_agent_fee" ? [STRK, E18, 1n] : [0n],
    },
    wallet: { address: "0x123", execute: async () => { sends++ } },
    vault: VAULT, pool: POOL, registry: REGISTRY,
  } as unknown as VaultProofParams
  await assert.rejects(fundVault({ ...params, token: TOKEN, amount: E18, registered: false }), /Public funding is disabled/)
  await assert.rejects(registerVault(params), /Public funding is disabled/)
  assert.equal(sends, 0)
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

test("STRK20 checks registration again and requests only an atomic wallet deposit and private transfer", async () => {
  let key = 0n
  let selected = true
  const requests: unknown[] = []
  const provider = {
    callContract: async ({ entrypoint, calldata }: { entrypoint: string; calldata: string[] }) => {
      assert.equal(entrypoint, "get_public_key")
      assert.equal(BigInt(calldata[0]), VAULT)
      return [String(key)]
    },
    waitForTransaction: async (hash: string) => ({ isSuccess: () => hash === "0xabc" }),
  } as unknown as VaultProofParams["provider"]
  const params = {
    provider,
    wallet: { request: async (req: unknown) => { requests.push(req); return { transaction_hash: "0xabc" } } },
    pool: POOL, vault: VAULT, token: TOKEN, amount: 17n, viewingPublicKey: 123n,
    stillSelected: () => selected, onStep: () => {},
  }
  await assert.rejects(depositToAgent(params), /registration/)
  key = 321n
  await assert.rejects(depositToAgent(params), /registration/)
  key = 123n
  selected = false
  await assert.rejects(depositToAgent(params), /changed/)
  assert.equal(requests.length, 0)
  selected = true
  assert.equal(await depositToAgent(params), "0xabc")
  assert.deepEqual(requests, [{
    type: "wallet_strk20InvokeTransaction",
    params: { actions: [
      { type: "deposit", token: "0x7001", amount: "0x11" },
      { type: "transfer", token: "0x7001", amount: "0x11", recipient: "0x7a01" },
    ] },
  }])
  const unsupported = { request: async () => { throw new Error("method not found") } }
  await assert.rejects(depositToAgent({ ...params, wallet: unsupported }), /method not found/)
})
