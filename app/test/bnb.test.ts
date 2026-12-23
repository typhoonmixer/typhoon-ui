import test from "node:test"
import assert from "node:assert/strict"
import { Wallet, getBytes, keccak256, toBeHex, AbiCoder, concat } from "ethers"
import { prepareAgent } from "../src/lib/bnb-policy.ts"

const token = "0xae13d989dac2f0debff460ac112a837c89baa7cd"
test("BNB setup binds the viewing key, agent, payment limits and one allowed recipient", async () => {
  const owner = "0x1111111111111111111111111111111111111111"
  const setup = await prepareAgent(token, "0.001", "0.005", owner, true)
  const [agent, view, commitment, cipher] = setup.args
  const word = (x: string) => toBeHex(BigInt(x), 32)
  assert.equal(agent, new Wallet(setup.agentKey).address)
  assert.equal(view, keccak256(word(setup.viewingKey)))
  const material = keccak256(
    concat(
      ["0x545950484f4f4e5f5631", "0x504f4c494359", setup.viewingKey].map(word)
    )
  )
  const key = await crypto.subtle.importKey(
    "raw",
    getBytes(material),
    "AES-GCM",
    false,
    ["decrypt"]
  )
  const bytes = getBytes(cipher)
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12),
      additionalData: getBytes(commitment),
    },
    key,
    bytes.slice(12)
  )
  const abi = AbiCoder.defaultAbiCoder()
  const policy = Array.from(
    abi.decode(["uint256[19]"], new Uint8Array(plain))[0]
  )
  assert.equal(keccak256(abi.encode(["uint256[]"], [policy])), commitment)
  assert.deepEqual(policy.slice(1, 9), [
    0n,
    86400n,
    0n,
    3n,
    1n,
    BigInt(token),
    10n ** 15n,
    5n * 10n ** 15n,
  ])
  assert.equal(policy[18], BigInt(owner))
})
test("BNB refuses accidental unlimited amounts", async () => {
  for (const [single, total] of [
    ["0", "1"],
    ["1", "0.1"],
    ["-1", "10"],
  ]) {
    await assert.rejects(prepareAgent(token, single, total, "", false))
  }
})
