// The one-time Laso setup or ID check: which real-world services need it, the steps only the owner
// can do, the message the owner sends the agent, and the copy shown in the Real-world guardrails and spending.
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"

import {
  ID_CHECK_NOTE,
  ID_CHECK_SERVICES,
  NO_ID_CHECK_SERVICES,
  SERVICES,
  humanStepNote,
  idCheckBadgeLabel,
  idCheckDismissLabel,
  idCheckExplanation,
  idCheckFootnote,
  idCheckHeading,
  idCheckPrompt,
  idCheckSteps,
  idCheckUndoLabel,
} from "../src/lib/typhoon/core/services.ts"

const kindOf = (name: string) => SERVICES.find((s) => s.name === name)!.kind

test("exactly three services need a one-time Laso setup or ID check, and four need none", () => {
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

test("Subscriptions lists its three one-time setup steps, the card-view email note, and the setup prompt", () => {
  const subs = kindOf("Subscriptions")
  assert.equal(idCheckHeading(subs), "One-time Laso setup (3 steps)")
  assert.deepEqual(idCheckSteps(subs), [
    "Verify your identity with Laso.",
    "Link the card issuer by entering the one-time email code it sends and accepting the disclosure.",
    "Share your verification with the card issuer and accept its terms (plus any extra fields such as tax ID or phone if asked).",
  ])
  assert.equal(
    idCheckFootnote(subs),
    "Whenever your agent views a new card number or CVV, the card issuer also emails you a one-click approval link."
  )
  assert.equal(idCheckFootnote(subs, "  "), idCheckFootnote(subs))
  assert.match(idCheckFootnote(subs, "Atlas")!, /^Whenever Atlas views a new card number or CVV/)
  assert.equal(idCheckPrompt(subs), "Help me finish my one-time Laso setup for Subscriptions")
  assert.match(idCheckExplanation(subs, "Atlas")!, /one-time Laso setup yourself/)
  assert.match(idCheckExplanation(subs, "Atlas")!, /only Atlas can sign in to it/)
  assert.match(idCheckExplanation(subs, "  ")!, /only your agent can sign in to it/)
  assert.equal(idCheckDismissLabel(subs), "Already completed")
  assert.equal(idCheckBadgeLabel(subs, false), "3-step Laso setup")
  assert.equal(idCheckBadgeLabel(subs, true), "Setup complete")
  assert.equal(idCheckUndoLabel(subs), "Mark as not completed")
})

test("Bank payments lists its two one-time setup steps and the setup prompt", () => {
  const bank = kindOf("Bank payments")
  assert.equal(idCheckHeading(bank), "One-time Laso setup (2 steps)")
  assert.deepEqual(idCheckSteps(bank), [
    "Verify your identity with Laso.",
    "Open your Laso banking profile and add each recipient's bank account (routing number, account number, and holder name up to 22 characters) before sending.",
  ])
  assert.equal(idCheckFootnote(bank), undefined)
  assert.equal(idCheckPrompt(bank), "Help me finish my one-time Laso setup for Bank payments")
  assert.match(idCheckExplanation(bank, "Atlas")!, /Before Bank payments can be used/)
  assert.equal(idCheckDismissLabel(bank), "Already completed")
  assert.equal(idCheckBadgeLabel(bank, false), "2-step Laso setup")
  assert.equal(idCheckBadgeLabel(bank, true), "Setup complete")
})

test("Venmo and PayPal keeps the concise one-time ID check copy", () => {
  const venmo = kindOf("Venmo and PayPal")
  assert.equal(idCheckHeading(venmo), "One-time ID check with Laso")
  assert.deepEqual(idCheckSteps(venmo), [])
  assert.equal(idCheckFootnote(venmo), undefined)
  assert.equal(idCheckPrompt(venmo), "Give me my Laso ID check link for Venmo and PayPal")
  assert.equal(
    idCheckExplanation(venmo, "Atlas"),
    "Laso needs to verify your identity once before it can be used for Venmo and PayPal. This service’s wallet is its own Laso account, and only Atlas holds its key to sign in, so Atlas creates your one-time verification link. Copy the message below and send it to Atlas."
  )
  assert.equal(idCheckDismissLabel(venmo), "Already verified")
  assert.equal(idCheckBadgeLabel(venmo, false), "ID check with Laso")
  assert.equal(idCheckBadgeLabel(venmo, true), "ID verified")
  assert.equal(idCheckUndoLabel(venmo), "Mark as not verified")
})

test("services without a setup have no prompt, heading, steps, or explanation", () => {
  for (const s of NO_ID_CHECK_SERVICES) {
    assert.equal(idCheckPrompt(s.kind), undefined, s.name)
    assert.equal(idCheckHeading(s.kind), undefined, s.name)
    assert.equal(idCheckExplanation(s.kind, "Atlas"), undefined, s.name)
    assert.deepEqual(idCheckSteps(s.kind), [], s.name)
    assert.equal(idCheckFootnote(s.kind), undefined, s.name)
  }
  assert.equal(idCheckPrompt(99), undefined)
  assert.equal(idCheckHeading(99), undefined)
})

test("Payouts to a debit card needs no upfront ID check and explains the recipient's payout link", () => {
  const debit = kindOf("Payouts to a debit card")
  assert.equal(SERVICES.find((s) => s.kind === debit)!.needsIdCheck, false)
  assert.equal(
    humanStepNote(debit),
    "No upfront ID check is needed. For each payout, the recipient opens the payout link and enters their debit card details (sender name, debit card number, and cardholder name) to receive the funds."
  )
  for (const s of SERVICES) if (s.kind !== debit) assert.equal(humanStepNote(s.kind), undefined, s.name)
})

test("the Real-world guardrails note splits services by upfront setup and names the debit payout step", () => {
  assert.equal(
    ID_CHECK_NOTE,
    "US prepaid card, International card, Gift cards and Payouts to a debit card need no upfront setup or ID check; for Payouts to a debit card, the recipient only opens the payout link and enters their debit card details. Subscriptions, Venmo and PayPal and Bank payments need a one-time setup in Laso, which you complete yourself, before they can be used."
  )
})

test("the callout and pages render the steps, the debit note, and the service-specific labels", () => {
  const callout = readFileSync(new URL("../src/components/typhoon/id-check-callout.tsx", import.meta.url), "utf8")
  assert.match(callout, /<ol /)
  assert.match(callout, /idCheckSteps\(kind\)/)
  assert.match(callout, /idCheckFootnote\(kind, agentName\)/)
  assert.match(callout, /idCheckDismissLabel\(kind\)/)
  for (const page of ["../src/pages/guardrails.tsx", "../src/pages/spending.tsx"]) {
    const src = readFileSync(new URL(page, import.meta.url), "utf8")
    assert.match(src, /<HumanStepNote kind=/, page)
  }
})

test("no em dashes in the ID check copy or the components that show it", () => {
  const strings = [
    ID_CHECK_NOTE,
    ...SERVICES.flatMap((s) => [
      idCheckPrompt(s.kind) ?? "",
      idCheckHeading(s.kind) ?? "",
      idCheckExplanation(s.kind, "Atlas") ?? "",
      idCheckFootnote(s.kind, "Atlas") ?? "",
      humanStepNote(s.kind) ?? "",
      idCheckDismissLabel(s.kind),
      idCheckBadgeLabel(s.kind, false),
      idCheckBadgeLabel(s.kind, true),
      idCheckUndoLabel(s.kind),
      ...idCheckSteps(s.kind),
    ]),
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
