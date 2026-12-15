import assert from "node:assert/strict"
import { test } from "node:test"
import { decryptContacts, decryptGuardrails, derivePublicKey, encryptGuardrails } from "../src/lib/typhoon/core/index.ts"
import {
  BLOCKS_PER_DAY,
  defaultDraft,
  draftToContacts,
  draftToGuardrails,
  guardrailsToDraft,
} from "../src/lib/typhoon/guardrails.ts"

const USDC = 0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fbn
const tokens = { nameOf: () => "USDC", decimalsOf: () => 6 }
const decimals = () => 6

test("saved guardrails, decrypted with the viewing key, come back as the same draft", () => {
  const block = 1_000_000n
  const draft = {
    ...defaultDraft(),
    expiryDays: "7",
    maxTxs: "4",
    enforceAllowlist: true,
    rules: [{ token: `0x${USDC.toString(16)}`, perTx: "12.5", perWindow: "100" }],
    recipients: [`0x${(0xabcn).toString(16).padStart(64, "0")}`],
    protocols: ["0x123"],
    usdcPerTx: "5",
    usdcPerWindow: "50",
  }
  const g = draftToGuardrails(draft, block, tokens)
  const viewingKey = 0x1234567n
  const owner = 0xbeefn
  const encrypted = encryptGuardrails({ owner, vaultViewingPublicKey: derivePublicKey(viewingKey), guardrails: g })
  const back = guardrailsToDraft(decryptGuardrails({ owner, viewingKey, encrypted }), block, decimals)
  assert.equal(back.expiry, "days")
  assert.equal(back.expiryDays, "7")
  assert.deepEqual(back.rules, [{ token: `0x${USDC.toString(16).padStart(64, "0")}`, perTx: "12.5", perWindow: "100" }])
  assert.deepEqual(back.recipients, draft.recipients)
  assert.deepEqual(draftToGuardrails(back, block, tokens), g)
})

test("expiry: never stays never, days left round up, and an expired one shows 1 day", () => {
  const base = draftToGuardrails({ ...defaultDraft(), enforceAllowlist: false }, 0n, tokens)
  assert.equal(guardrailsToDraft({ ...base, expiryBlock: 0n }, 5n, decimals).expiry, "never")
  assert.equal(guardrailsToDraft({ ...base, expiryBlock: 10n + BLOCKS_PER_DAY + 1n }, 10n, decimals).expiryDays, "2")
  assert.equal(guardrailsToDraft({ ...base, expiryBlock: 9n }, 10n, decimals).expiryDays, "1")
  assert.deepEqual(guardrailsToDraft({ ...base, recipients: [] }, 0n, decimals).recipients, [""])
})

test("wallet names are saved with the guardrails and come back on the same wallets", () => {
  const a = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`
  const draft = {
    ...defaultDraft(),
    enforceAllowlist: true,
    recipients: [a(0xb0bn), a(0xa7an), a(0xc0cn)],
    recipientNames: [" John ", "", "Ana"],
  }
  const g = draftToGuardrails(draft, 0n, tokens)
  const contacts = draftToContacts(draft)
  assert.deepEqual(contacts, [
    { name: "John", address: 0xb0bn },
    { name: "Ana", address: 0xc0cn },
  ])
  const viewingKey = 0x1234567n
  const encrypted = encryptGuardrails({ owner: 1n, vaultViewingPublicKey: derivePublicKey(viewingKey), guardrails: g, contacts })
  const read = decryptContacts({ viewingKey, encrypted, contacts: encrypted.contacts, recipients: g.recipients })
  const back = guardrailsToDraft(g, 0n, decimals, read)
  assert.deepEqual(back.recipientNames, ["John", "", "Ana"])
  // One name for two wallets, or a name too long, is refused in plain words.
  assert.throws(() => draftToContacts({ ...draft, recipientNames: ["John", "john", ""] }), /both named/)
  assert.throws(() => draftToContacts({ ...draft, recipientNames: ["x".repeat(32), "", ""] }), /too long/)
  // With the list off, no names are saved.
  assert.deepEqual(draftToContacts({ ...draft, enforceAllowlist: false }), [])
})

test("a wallet's own limit, in dollars, is saved with it and comes back on the same wallet", () => {
  const a = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`
  const draft = {
    ...defaultDraft(),
    enforceAllowlist: true,
    recipients: [a(0xb0bn), "", a(0xa7an)],
    recipientNames: ["John", "", "Ana"],
    recipientLimits: ["$20", "", ""],
  }
  const g = draftToGuardrails(draft, 0n, tokens)
  assert.deepEqual(g.recipients, [0xb0bn, 0xa7an])
  assert.deepEqual(g.recipientMaxUsdcPerTx, [20_000_000n, 0n])
  const viewingKey = 0x1234567n
  const encrypted = encryptGuardrails({ owner: 1n, vaultViewingPublicKey: derivePublicKey(viewingKey), guardrails: g })
  const back = guardrailsToDraft(decryptGuardrails({ owner: 1n, viewingKey, encrypted }), 0n, decimals)
  assert.deepEqual(back.recipientLimits, ["20", ""])
  // No limit on any wallet: none saved.
  assert.equal(draftToGuardrails({ ...draft, recipientLimits: ["", "", ""] }, 0n, tokens).recipientMaxUsdcPerTx, undefined)
  assert.throws(() => draftToGuardrails({ ...draft, recipientLimits: ["0", "", ""] }, 0n, tokens), /above \$0/)
  assert.throws(() => draftToGuardrails({ ...draft, recipientLimits: ["abc", "", ""] }, 0n, tokens), /John/)
})
