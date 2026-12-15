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
