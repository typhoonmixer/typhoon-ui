import assert from "node:assert/strict"
import { test } from "node:test"
import { agentStatus, agentsSummary } from "../src/lib/agents.ts"

const v = (hasAgent: boolean, paused: boolean, guardrailsVersion: bigint) => ({
  hasAgent,
  paused,
  guardrailsVersion,
})

test("agentStatus: no agent beats paused, paused beats active", () => {
  assert.deepEqual(agentStatus(v(false, false, 0n)), {
    word: "No access key",
    variant: "warning",
  })
  assert.equal(agentStatus(v(false, true, 1n)).word, "No access key")
  assert.equal(agentStatus(v(true, true, 1n)).word, "Paused")
  assert.deepEqual(agentStatus(v(true, false, 1n)), {
    word: "Active",
    variant: "success",
  })
})

test("agentsSummary counts agents by state, in plain words", () => {
  assert.equal(agentsSummary([v(true, false, 2n)]), "1 agent · 1 active")
  assert.equal(
    agentsSummary([v(true, false, 1n), v(true, true, 0n), v(false, false, 0n)]),
    "3 agents · 1 active · 1 paused · 1 without an agent · 2 without guardrails"
  )
  assert.equal(agentsSummary([]), "0 agents")
})
