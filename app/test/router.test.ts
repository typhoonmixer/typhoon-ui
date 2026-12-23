import assert from "node:assert/strict"
import { test } from "node:test"
import {
  canonicalHash,
  fundingHash,
  guardrailsHash,
  parseFundingMethod,
  parseGuardrailsTab,
  parsePage,
} from "../src/lib/router.ts"

test("parsePage ignores a query string and a trailing hash fragment", () => {
  assert.equal(parsePage("#/guardrails"), "guardrails")
  assert.equal(parsePage("#/guardrails?tab=defi"), "guardrails")
  assert.equal(parsePage("#/guardrails?tab=general"), "guardrails")
  assert.equal(parsePage("/guardrails?tab=defi"), "guardrails")
  assert.equal(parsePage("#/overview"), "overview")
  assert.equal(parsePage("#/agents"), "agents")
  assert.equal(parsePage("#/agents?x=1"), "agents")
  // The old Agent page is now part of Agents.
  assert.equal(parsePage("#/agent"), "agents")
  assert.equal(parsePage("#/agent?x=1"), "agents")
  assert.equal(parsePage("#/history"), "history")
  assert.equal(parsePage("#/spending"), "spending")
  assert.equal(parsePage("#/missing"), "overview")
  assert.equal(parsePage("#agent"), "developer")
  assert.equal(parsePage("#agent?x=1"), "developer")
})

test("parseGuardrailsTab reads tab=defi and defaults to general", () => {
  assert.equal(parseGuardrailsTab("#/guardrails"), "general")
  assert.equal(parseGuardrailsTab("#/guardrails?tab=general"), "general")
  assert.equal(parseGuardrailsTab("#/guardrails?tab=defi"), "defi")
  assert.equal(parseGuardrailsTab("#/guardrails?tab=other"), "general")
  assert.equal(parseGuardrailsTab(""), "general")
  assert.equal(guardrailsHash("general"), "#/guardrails")
  assert.equal(guardrailsHash("defi"), "#/guardrails?tab=defi")
})

test("parseFundingMethod reads via=private and defaults to a deposit", () => {
  assert.equal(parsePage("#/funding?via=private"), "funding")
  assert.equal(parseFundingMethod("#/funding"), "deposit")
  assert.equal(parseFundingMethod("#/funding?via=deposit"), "deposit")
  assert.equal(parseFundingMethod("#/funding?via=private"), "private")
  assert.equal(parseFundingMethod("#/funding?via=other"), "deposit")
  assert.equal(parseFundingMethod(""), "deposit")
  assert.equal(fundingHash("deposit"), "#/funding")
  assert.equal(fundingHash("private"), "#/funding?via=private")
})

test("canonicalHash rewrites only the old #/agent link", () => {
  assert.equal(canonicalHash("#/agent"), "#/agents")
  assert.equal(canonicalHash("#/agent?x=1"), "#/agents")
  assert.equal(canonicalHash("#/agents"), undefined)
  assert.equal(canonicalHash("#agent"), undefined)
  assert.equal(canonicalHash("#/guardrails"), undefined)
})
