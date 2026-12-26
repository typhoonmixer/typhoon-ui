import test from "node:test"
import assert from "node:assert/strict"
import { Wallet, ZeroAddress, keccak256, toBeHex } from "ethers"

import {
  CHAIN_ID,
  REGISTRY,
  WBNB,
  agentWalletOf,
  discoverVaults,
  identityKeyOf,
  keysTypedData,
  linkedSeed,
  ownerWalletOf,
  privateSeed,
  openContacts,
  openName,
  openPolicy,
  openRecord,
  paymentCount,
  sealContacts,
  sealName,
  sealPolicy,
  seedOf,
  setupFile,
  slotOf,
  viewingCommitment,
  viewingKeyOf,
} from "../src/lib/typhoon/bnb/chain.ts"
import { decodeGuardrails, decodeSpendState, encodeGuardrails } from "../src/lib/typhoon/core/guardrails.ts"
// The BNB skill's own decoding: what the agent reads must be what the app sealed.
import * as skill from "../../EVM-next/typhoon-agentic-wallet-evm/scripts/wallet.mjs"

import * as codec from "../../EVM-next/typhoon-agentic-wallet-evm/scripts/guardrails.mjs"

const { decryptPolicy, limits } = skill

const owner = new Wallet("0x" + "11".repeat(32))
const recipient = 0x2222222222222222222222222222222222222222n
const policy = {
  expiryBlock: 0n,
  windowBlocks: 192_000n,
  maxTxsPerWindow: 5,
  allowWithdraw: false,
  enforceAllowlist: true,
  tokenRules: [{ token: BigInt(WBNB), maxPerTx: 10n ** 15n, maxPerWindow: 5n * 10n ** 15n }],
  recipients: [recipient],
  protocols: [],
}

async function keys() {
  const t = keysTypedData(owner.address)
  const seed = seedOf(await owner.signTypedData(t.domain, t.types, t.message))
  return { seed, k: viewingKeyOf(seed) }
}

test("keys come from one connect signature: same wallet, same keys; each agent generation is new", async () => {
  const a = await keys()
  const b = await keys()
  assert.equal(a.seed, b.seed)
  assert.equal(a.k, b.k)
  assert.ok(a.k > 0n && a.k < 1n << 248n)
  assert.equal(viewingCommitment(a.k), keccak256(toBeHex(a.k, 32)))
  assert.notEqual(agentWalletOf(a.seed, 0n).address, agentWalletOf(a.seed, 1n).address)
  // The typed message names the same purpose, registry and owner as Starknet's SNIP-12 one.
  const t = keysTypedData(owner.address)
  assert.deepEqual(Object.keys(t.message), ["purpose", "registry", "owner"])
  assert.equal(t.message.registry, REGISTRY)
  assert.equal(t.message.purpose, "Typhoon vault keys v1")
})

test("a second private agent has independent keys and both can be found again from one signature", async () => {
  const { seed } = await keys()
  const first = privateSeed(seed, 0)
  const second = privateSeed(seed, 1)
  assert.equal(first, seed)
  const seeds = [first, second, linkedSeed(seed)]
  assert.equal(new Set(seeds.map(viewingKeyOf)).size, 3)
  assert.equal(new Set(seeds.map((s) => agentWalletOf(s, 0n).address)).size, 3)
  assert.notEqual(agentWalletOf(first, 1n).address, agentWalletOf(second, 0n).address)
  const registry = new Map([[ownerWalletOf(first).address, toBeHex(1, 20)]])
  const find = () => discoverVaults(owner.address, seed, async (address) => registry.get(address) ?? ZeroAddress)
  assert.equal((await find()).nextPrivate, 1)
  registry.set(ownerWalletOf(second).address, toBeHex(2, 20))
  const { vaults, nextPrivate } = await find()
  assert.equal(nextPrivate, 2)
  assert.deepEqual(vaults.map((v) => v.seed), [first, second])
  assert.deepEqual(vaults.map((v) => v.address), [...registry.values()])
})

test("a linked vault does not hide private agents or reuse the original linked keys", async () => {
  const { seed } = await keys()
  const registry = new Map([[owner.address, toBeHex(1, 20)]])
  const lookup = async (address: string) => registry.get(address) ?? ZeroAddress
  const find = () => discoverVaults(owner.address, seed, lookup)
  assert.equal((await find()).nextPrivate, 1)
  registry.set(ownerWalletOf(privateSeed(seed, 1)).address, toBeHex(2, 20))
  assert.equal((await find()).vaults.length, 2)
  // Previous clients could create a private agent at zero even with a linked vault present.
  registry.set(ownerWalletOf(seed).address, toBeHex(3, 20))
  const { vaults, nextPrivate } = await find()
  assert.equal(nextPrivate, 2)
  assert.deepEqual(vaults.map((v) => v.seed), [linkedSeed(seed), seed, privateSeed(seed, 1)])
  assert.equal((await discoverVaults(owner.address, undefined, lookup)).vaults.length, 1)
})

test("the sealed policy opens to the same guardrails in the app and in the BNB skill", async () => {
  const { k } = await keys()
  const words = encodeGuardrails(policy)
  const sealed = await sealPolicy(k, words)
  // App side.
  assert.deepEqual(await openPolicy(k, sealed.commitment, sealed.encrypted), words)
  assert.deepEqual(decodeGuardrails(await openPolicy(k, sealed.commitment, sealed.encrypted)).tokenRules, policy.tokenRules)
  // Skill side: the envelope is [blinding word, ...the Cairo words].
  const envelope = decryptPolicy(Buffer.from(sealed.encrypted.slice(2), "hex"), k, BigInt(sealed.commitment))
  assert.deepEqual(envelope, sealed.envelope)
  assert.deepEqual(envelope.slice(1), words)
  const now = 1_000n
  const left = limits(envelope, Array(11).fill(0n), now)
  assert.deepEqual(left.recipients, ["0x" + recipient.toString(16)])
  // A new seal of the same rules is a new commitment (the blinding word), and another key can't open it.
  assert.notEqual((await sealPolicy(k, words)).commitment, sealed.commitment)
  await assert.rejects(openPolicy(k + 1n, sealed.commitment, sealed.encrypted))
})

test("a payment's slot and record are the same in the app and in the BNB skill, and name no vault", async () => {
  const { k } = await keys()
  const vault = "0x3333333333333333333333333333333333333333"
  const id = identityKeyOf(k, vault)
  assert.equal(id, skill.identityKey(vault, k, REGISTRY))
  const used = [960_000n, 2n, BigInt(WBNB), 3n * 10n ** 15n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]
  // Sealed as Guardrails.sol does: the salt is a keyed hash of the counters, and one key masks each word.
  const cut = (1n << 248n) - 1n
  const word = (text: string) => BigInt("0x" + Buffer.from(text).toString("hex"))
  const salt = skill.digest(word("TY_SEAL"), CHAIN_ID, id, 1n, skill.digest(...used)) & cut
  const key = skill.digest(word("TY_MASK"), CHAIN_ID, id, 1n, salt)
  const masked = used.map((u, i) => u ^ (skill.digest(key, BigInt(i)) & cut))
  assert.deepEqual(openRecord(id, 1n, salt, masked), { state: decodeSpendState(used) })
  assert.deepEqual(codec.openRecord(id, CHAIN_ID, 1n, salt, masked), used)
  assert.equal(slotOf(id, 1n), skill.slotOf(id, CHAIN_ID, 1n))
  assert.notEqual(slotOf(id, 1n), slotOf(id, 2n))
  assert.notEqual(slotOf(id, 1n), slotOf(identityKeyOf(k + 1n, vault), 1n))
  // Another agent's key, another payment or a changed counter doesn't open it.
  assert.throws(() => openRecord(identityKeyOf(k + 1n, vault), 1n, salt, masked), /TY_RECORD/)
  assert.throws(() => openRecord(id, 2n, salt, masked), /TY_RECORD/)
  assert.throws(() => openRecord(id, 1n, salt, masked.with(3, masked[3] ^ 1n)), /TY_RECORD/)
  assert.ok(![salt, slotOf(id, 1n), ...masked].some((x) => x === BigInt(vault)))
})

test("the app counts an agent's payments in a few reads", async () => {
  for (const count of [0n, 1n, 2n, 5n, 33n, 1000n, 65_536n]) {
    let reads = 0
    const written = async (indices: bigint[]) => (reads++, indices.map((i) => i < count))
    assert.equal(await paymentCount(written), count)
    assert.ok(reads <= 5)
  }
})

test("agent and recipient names round-trip and stay unreadable without the keys", async () => {
  const { seed, k } = await keys()
  const words = await sealName(seed, "Shopping agent\u241f03")
  assert.equal(words.length, 8)
  // Each is a full bytes32, as the vault's setName and its EIP-712 type take them.
  for (const w of words) assert.match(w, /^0x[0-9a-f]{64}$/)
  assert.equal(await openName(seed, words), "Shopping agent\u241f03")
  assert.equal(await openName(keccak256(seed), words), undefined)
  const contacts = sealContacts(k, ["john", "", "café"])
  assert.equal(contacts.length, 4)
  assert.deepEqual(openContacts(k, contacts), ["john", "", "café"])
  assert.notDeepEqual(openContacts(k + 1n, contacts), ["john", "", "café"])
  assert.deepEqual(sealContacts(k, ["", ""]), [])
  assert.throws(() => sealContacts(k, ["x".repeat(32)]))
})

test("the setup file has what the BNB skill checks", async () => {
  const { seed, k } = await keys()
  const agent = agentWalletOf(seed, 0n)
  const file = JSON.parse(setupFile({ agentKey: agent.privateKey, viewingKey: k, owner: owner.address, vault: REGISTRY }))
  assert.match(file.agentKey, /^0x[0-9a-fA-F]{64}$/)
  assert.match(file.viewingKey, /^0x[0-9a-fA-F]{1,64}$/)
  assert.equal(BigInt(file.viewingKey), k)
  assert.equal(file.vaultOwner, owner.address)
  assert.match(file.rpcUrl, /^https:\/\//)
  assert.equal(file.deployment, "bnb-testnet.json")
})
