import assert from "node:assert/strict"
import { test } from "node:test"
import {
  builtinDeployment,
  chainLabel,
  DEPLOYMENTS,
  hexChainId,
  HEX_CHAIN_ID,
  normalizeChainId,
} from "../src/lib/typhoon/deployments.ts"

test("normalizeChainId accepts names and hex", () => {
  assert.equal(normalizeChainId("SN_SEPOLIA"), "SN_SEPOLIA")
  assert.equal(normalizeChainId("sepolia"), "SN_SEPOLIA")
  assert.equal(normalizeChainId("Starknet Sepolia"), "SN_SEPOLIA")
  assert.equal(normalizeChainId(HEX_CHAIN_ID.SN_SEPOLIA), "SN_SEPOLIA")
  assert.equal(
    normalizeChainId(HEX_CHAIN_ID.SN_SEPOLIA.toUpperCase()),
    "SN_SEPOLIA"
  )
  assert.equal(
    normalizeChainId("0x0" + HEX_CHAIN_ID.SN_SEPOLIA.slice(2)),
    "SN_SEPOLIA"
  )
  assert.equal(normalizeChainId(HEX_CHAIN_ID.SN_MAIN), "SN_MAIN")
  assert.equal(normalizeChainId("SN_MAINNET"), "SN_MAIN")
  assert.equal(normalizeChainId("mainnet"), "SN_MAIN")
  assert.equal(normalizeChainId(""), "")
  assert.equal(normalizeChainId(undefined), "")
})

test("hexChainId and labels", () => {
  assert.equal(hexChainId("SN_SEPOLIA"), HEX_CHAIN_ID.SN_SEPOLIA)
  assert.equal(hexChainId("SN_MAIN"), HEX_CHAIN_ID.SN_MAIN)
  assert.equal(chainLabel("SN_SEPOLIA"), "STARKNET SEPOLIA")
  assert.equal(chainLabel("0x534e5f4d41494e"), "STARKNET MAINNET")
  assert.equal(chainLabel(""), "UNKNOWN NETWORK")
})

test("builtin deployments", () => {
  const sepolia = builtinDeployment("SN_SEPOLIA")
  assert.ok(sepolia)
  assert.equal(sepolia.registry, DEPLOYMENTS.SN_SEPOLIA!.registry)
  assert.equal(sepolia.pool, DEPLOYMENTS.SN_SEPOLIA!.pool)
  assert.equal(sepolia.rpcUrl, "")
  assert.equal(
    builtinDeployment(HEX_CHAIN_ID.SN_SEPOLIA)?.chainId,
    "SN_SEPOLIA"
  )
  // Mainnet, deployed 2026-12-15 on StarkWare's STRK20 pool (contracts/deployments/mainnet.json).
  const mainnet = builtinDeployment("SN_MAIN")
  assert.equal(mainnet?.registry, "0x107c33f8e335f9c279d568176276007a0f70bb9b33e1dfa57f2fca75a5d140d")
  assert.equal(mainnet?.pool, "0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812a")
  assert.equal(builtinDeployment(""), null)
  assert.equal(builtinDeployment("SN_DEVNET"), null)
})
