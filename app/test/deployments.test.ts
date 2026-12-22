import assert from "node:assert/strict"
import { test } from "node:test"
import {
  builtinDeployment,
  chainLabel,
  DEPLOYMENTS,
  hexChainId,
  HEX_CHAIN_ID,
  normalizeChainId,
  PUBLIC_RPC,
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
  // The fallback read node is always the built-in public one: no private node is configurable.
  assert.equal(sepolia.rpcUrl, PUBLIC_RPC.SN_SEPOLIA)
  assert.equal(
    builtinDeployment(HEX_CHAIN_ID.SN_SEPOLIA)?.chainId,
    "SN_SEPOLIA"
  )
  const mainnet = builtinDeployment("SN_MAIN")
  assert.ok(mainnet)
  assert.equal(mainnet.registry, DEPLOYMENTS.SN_MAIN!.registry)
  assert.equal(mainnet.pool, DEPLOYMENTS.SN_MAIN!.pool)
  assert.equal(
    BigInt(mainnet.registry),
    0x48d0b9295b8812fa352e3405d77eb5c69dfab1fcf8e68e857828a2c8f5b139dn
  )
  assert.equal(
    BigInt(mainnet.pool),
    0x040337b1af3c663e86e333bab5a4b28da8d4652a15a69beee2b677776ffe812an
  )
  assert.equal(mainnet.rpcUrl, PUBLIC_RPC.SN_MAIN)
  assert.equal(builtinDeployment(HEX_CHAIN_ID.SN_MAIN)?.chainId, "SN_MAIN")
  assert.equal(builtinDeployment(""), null)
  assert.equal(builtinDeployment("SN_DEVNET"), null)
})

test("no VITE_* value can carry a secret into the public bundle", async () => {
  // Vite compiles every VITE_* variable into the bundle when the code touches the env object as a
  // whole, and each one it names. So: only import.meta.env.<NAME> (or import.meta.url), no RPC URL.
  const { readFile, readdir } = await import("node:fs/promises")
  const dir = new URL("../src/", import.meta.url)
  const files = (await readdir(dir, { recursive: true })).filter((f) => /\.tsx?$/.test(f))
  for (const f of files) {
    const src = await readFile(new URL(f, dir), "utf8")
    for (const m of src.matchAll(/import\s*\.\s*meta\b[\s\S]{0,40}/g)) {
      assert.match(m[0], /^import\.meta\.(env\.[A-Z_][A-Z0-9_]*\b|url\b)/, `${f}: ${m[0].split("\n")[0]}`)
    }
    assert.doesNotMatch(src, /env\.VITE_RPC_URL|"VITE_RPC_URL"/, `${f} reads VITE_RPC_URL`)
  }
})
