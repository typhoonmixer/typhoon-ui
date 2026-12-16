// The setup file's name is what the skill's `connect` looks for in the agent's Downloads
// (typhoon-setup-*.env), so the human only downloads it and tells the agent.
import assert from "node:assert/strict"
import test from "node:test"

import { setupFileName } from "../src/lib/typhoon/format.ts"

test("the setup file is named typhoon-setup-<agent name>.env, as the skill looks for it", () => {
  assert.equal(setupFileName("Agent 1"), "typhoon-setup-agent-1.env")
  assert.equal(setupFileName("  Shopping Bot!  "), "typhoon-setup-shopping-bot.env")
  assert.equal(setupFileName("Café Agent"), "typhoon-setup-cafe-agent.env")
  assert.equal(setupFileName("???"), "typhoon-setup-agent.env")
  for (const name of ["Agent 1", "x".repeat(200), "a/b\\c"]) {
    assert.match(setupFileName(name), /^typhoon-setup[\w-]*\.env$/)
  }
})

test("the setup file never carries the app's own RPC URL: it gets a public node per chain", async () => {
  const { handoffEnv } = await import("../src/lib/typhoon/handoff.ts")
  const secretRpc = "https://starknet-mainnet.example.com/v2/PRIVATE_API_KEY"
  const agent = { agentIndex: 0n, agentPrivateKey: 0x123n }
  for (const [chainId, publicRpc] of [
    ["0x534e5f4d41494e", "https://api.zan.top/public/starknet-mainnet/rpc/v0_10"],
    ["SN_SEPOLIA", "https://api.zan.top/public/starknet-sepolia/rpc/v0_10"],
  ]) {
    const env = handoffEnv({ chainId, registry: "0x1", pool: "0x2", rpcUrl: secretRpc }, 0x3n, 0x4n, agent)
    assert.ok(!env.includes("PRIVATE_API_KEY"), "the app's RPC key leaked into the setup file")
    assert.match(env, new RegExp(`^TYPHOON_RPC_URL=${publicRpc.replace(/[.]/g, "\\.")}$`, "m"))
  }
})
