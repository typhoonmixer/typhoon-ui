import assert from "node:assert/strict"
import { test } from "node:test"

import { AVATAR_CODES, decodeProfile, defaultAvatar, encodeProfile } from "../src/lib/agent-profile.ts"
import { decryptAgentName, MAX_NAME_BYTES, ownerCalls } from "../src/lib/typhoon/core/index.ts"
import { setupFileName } from "../src/lib/typhoon/format.ts"

test("the avatar suffix is the last part of the encrypted name, never the visible label", () => {
  const stored = encodeProfile("  dante  ", "01")
  assert.equal(stored, String.raw`dante\\#01`)
  const profile = decodeProfile(stored)
  assert.deepEqual(profile, { label: "dante", avatar: "01" })
  assert.equal(setupFileName(profile.label), "typhoon-setup-dante.env")
  assert.deepEqual(decodeProfile(String.raw`dante\#01`), profile)
  assert.deepEqual(decodeProfile(encodeProfile(String.raw`team\\#08`, "03")), {
    label: String.raw`team\\#08`, avatar: "03",
  })
})

test("ordinary and legacy names remain readable, with stable default avatars", () => {
  for (const name of ["dante", "Agent 1", "team#01", String.raw`a\\#99`, String.raw`a\\#01b`, "Béa 苗"]) {
    assert.deepEqual(decodeProfile(name), { label: name })
  }
  assert.equal(defaultAvatar(0), "01")
  assert.equal(defaultAvatar(AVATAR_CODES.length), "01")
  assert.equal(new Set(AVATAR_CODES).size, AVATAR_CODES.length)
})

test("all avatar codes round trip with a full-length name including Unicode", () => {
  for (const avatar of AVATAR_CODES) {
    for (const label of ["a".repeat(40), "🌊".repeat(40)]) {
      const stored = encodeProfile(label, avatar)
      assert.ok(new TextEncoder().encode(stored).length <= MAX_NAME_BYTES)
      assert.deepEqual(decodeProfile(stored), { label, avatar })
    }
  }
})

test("existing create_vault and set_name calls carry the encrypted profile with no extra fields", () => {
  const owner = { chainId: "SN_SEPOLIA", ownerPrivateKey: 0x0e1n }
  for (const ownerAddress of [undefined, 0x567n]) {
    const create = ownerCalls.createVault({
      ...owner, ownerAddress, registry: 0x123n, viewingPublicKey: 0x12n, agentPublicKey: 0x34n,
      name: encodeProfile("Dante", "01"),
    })
    const data = (create.calldata as string[]).map(BigInt)
    assert.equal(create.entrypoint, "create_vault")
    assert.equal(data[4], 8n)
    assert.deepEqual(decodeProfile(decryptAgentName(owner.ownerPrivateKey, data.slice(5, 13))!), {
      label: "Dante", avatar: "01",
    })
  }
  const edit = ownerCalls.setName({ ...owner, vault: 0x224n, nonce: 1n, name: encodeProfile("Dante", "12") })
  const data = (edit.calldata as string[]).map(BigInt)
  assert.equal(edit.entrypoint, "set_name")
  assert.equal(data[0], 8n)
  assert.deepEqual(decodeProfile(decryptAgentName(owner.ownerPrivateKey, data.slice(1, 9))!), {
    label: "Dante", avatar: "12",
  })
})
