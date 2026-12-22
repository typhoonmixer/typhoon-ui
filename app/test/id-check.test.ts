// The one-time Laso ID check: which real-world services need it, the message the owner sends the
// agent to get the verification link, and the copy shown in the Real-world guardrails and spending.
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

import {
  ID_CHECK_NOTE,
  ID_CHECK_SERVICES,
  NO_ID_CHECK_SERVICES,
  SERVICES,
  idCheckExplanation,
  idCheckPrompt,
} from "../src/lib/typhoon/core/services.ts"

test("exactly three services need the Laso ID check, and four need none", () => {
  assert.deepEqual(
    ID_CHECK_SERVICES.map((s) => s.name),
    ["Subscriptions", "Venmo and PayPal", "Bank payments"]
  )
  assert.deepEqual(
    NO_ID_CHECK_SERVICES.map((s) => s.name),
    ["US prepaid card", "International card", "Gift cards", "Payouts to a debit card"]
  )
  assert.equal(ID_CHECK_SERVICES.length + NO_ID_CHECK_SERVICES.length, SERVICES.length)
})

test("the ID check prompt names each service that needs it", () => {
  const byName = (name: string) => SERVICES.find((s) => s.name === name)!.kind
  assert.equal(idCheckPrompt(byName("Subscriptions")), "Give me my Laso ID check link for Subscriptions")
  assert.equal(idCheckPrompt(byName("Venmo and PayPal")), "Give me my Laso ID check link for Venmo and PayPal")
  assert.equal(idCheckPrompt(byName("Bank payments")), "Give me my Laso ID check link for Bank payments")
  for (const s of NO_ID_CHECK_SERVICES) {
    assert.equal(idCheckPrompt(s.kind), undefined, s.name)
    assert.equal(idCheckExplanation(s.kind, "Atlas"), undefined, s.name)
  }
  assert.equal(idCheckPrompt(99), undefined)
})

test("the ID check explanation names the agent and says it creates the link", () => {
  const subs = SERVICES.find((s) => s.name === "Subscriptions")!.kind
  const text = idCheckExplanation(subs, "Atlas")!
  assert.match(text, /verify your identity once/)
  assert.match(text, /for Subscriptions/)
  assert.match(text, /only Atlas holds its key/)
  assert.match(text, /Atlas creates your one-time verification link/)
  assert.match(idCheckExplanation(subs, "  ")!, /only your agent holds its key/)
})

test("the Real-world guardrails note splits services by ID check", () => {
  assert.equal(
    ID_CHECK_NOTE,
    "US prepaid card, International card, Gift cards and Payouts to a debit card need no ID check. Subscriptions, Venmo and PayPal and Bank payments need a one-time ID check with Laso before they can be used."
  )
})

test("no em dashes in the ID check copy or the components that show it", () => {
  const strings = [
    ID_CHECK_NOTE,
    ...SERVICES.flatMap((s) => [idCheckPrompt(s.kind) ?? "", idCheckExplanation(s.kind, "Atlas") ?? ""]),
  ]
  for (const s of strings) assert.ok(!s.includes("\u2014"), s)
  for (const f of [
    "../src/components/typhoon/id-check-callout.tsx",
    "../src/pages/spending.tsx",
    "../src/pages/guardrails.tsx",
    "../src/lib/typhoon/core/services.ts",
  ]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8")
    assert.ok(!src.includes("\u2014"), f)
  }
})
