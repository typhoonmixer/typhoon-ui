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
  idCheckHeading,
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
  assert.equal(idCheckPrompt(byName("Subscriptions")), "Help me finish my one-time Laso setup for Subscriptions")
  assert.equal(idCheckPrompt(byName("Venmo and PayPal")), "Give me my Laso ID check link for Venmo and PayPal")
  assert.equal(idCheckPrompt(byName("Bank payments")), "Give me my Laso ID check link for Bank payments")
  for (const s of NO_ID_CHECK_SERVICES) {
    assert.equal(idCheckPrompt(s.kind), undefined, s.name)
    assert.equal(idCheckExplanation(s.kind, "Atlas"), undefined, s.name)
  }
  assert.equal(idCheckPrompt(99), undefined)
})

const kindOf = (name: string) => SERVICES.find((s) => s.name === name)!.kind

test("Subscriptions asks for the one-time Laso setup with its three steps", () => {
  const subs = kindOf("Subscriptions")
  assert.equal(idCheckHeading(subs), "One-time Laso setup")
  assert.equal(idCheckPrompt(subs), "Help me finish my one-time Laso setup for Subscriptions")
  const text = idCheckExplanation(subs, "Atlas")!
  assert.equal(
    text,
    "Before Subscriptions can be funded, it needs a one-time Laso setup with three steps: verify your identity, link the card issuer, and share your verification and accept the terms in Laso. This service’s wallet is its own Laso account, and only Atlas can sign in to it, so Atlas starts your setup links and guides you through each step. Copy the message below and send it to Atlas."
  )
  assert.match(text, /verify your identity/)
  assert.match(text, /link the card issuer/)
  assert.match(text, /share your verification and accept the terms in Laso/)
  assert.match(idCheckExplanation(subs, "  ")!, /only your agent can sign in to it, so your agent starts your setup links/)
})

test("Venmo and PayPal and Bank payments keep the concise one-time ID check copy", () => {
  for (const name of ["Venmo and PayPal", "Bank payments"]) {
    const kind = kindOf(name)
    assert.equal(idCheckHeading(kind), "One-time ID check with Laso", name)
    assert.equal(idCheckPrompt(kind), `Give me my Laso ID check link for ${name}`, name)
    assert.equal(
      idCheckExplanation(kind, "Atlas"),
      `Laso needs to verify your identity once before it can be used for ${name}. This service’s wallet is its own Laso account, and only Atlas holds its key to sign in, so Atlas creates your one-time verification link. Copy the message below and send it to Atlas.`,
      name
    )
  }
  for (const s of NO_ID_CHECK_SERVICES) assert.equal(idCheckHeading(s.kind), undefined, s.name)
  assert.equal(idCheckHeading(99), undefined)
})

test("the ID check explanation names the agent and says it creates the link", () => {
  const text = idCheckExplanation(kindOf("Venmo and PayPal"), "Atlas")!
  assert.match(text, /verify your identity once/)
  assert.match(text, /for Venmo and PayPal/)
  assert.match(text, /only Atlas holds its key/)
  assert.match(text, /Atlas creates your one-time verification link/)
  assert.match(idCheckExplanation(kindOf("Bank payments"), "  ")!, /only your agent holds its key/)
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
    ...SERVICES.flatMap((s) => [idCheckPrompt(s.kind) ?? "", idCheckHeading(s.kind) ?? "", idCheckExplanation(s.kind, "Atlas") ?? ""]),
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
