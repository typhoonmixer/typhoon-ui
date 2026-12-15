import assert from "node:assert/strict"
import { test } from "node:test"
import {
  defaultDraft,
  draftToGuardrails,
  perPeriod,
  periodAdj,
  periodLength,
  maxPerPayment,
  maxPerPeriod,
  usdcPerPaymentLabel,
  usdcPerPeriodLabel,
  windowUnit,
  BLOCKS_PER_DAY,
  BLOCKS_PER_HOUR,
} from "../src/lib/typhoon/guardrails.ts"
import { describeDraft } from "../src/lib/typhoon/describe.ts"
import { decodeCairoString, parseDecimals } from "../src/lib/typhoon/token.ts"
import {
  E2E_SEPOLIA,
  findKnownToken,
  knownTokens,
} from "../src/lib/typhoon/networks.ts"

const USDC = 0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fbn
const draftWith = (token: bigint, perTx: string, perWindow: string) => ({
  ...defaultDraft(),
  rules: [{ token: `0x${token.toString(16)}`, perTx, perWindow }],
  recipients: [""],
  enforceAllowlist: false,
})
const facts = (decimals: Record<string, number | undefined>) => ({
  decimalsOf: (t: bigint) => decimals[`0x${t.toString(16)}`],
  nameOf: () => "USDC",
})

test("limits are encoded with the token’s own decimals (6 for USDC, 18 for an 18-decimal token)", () => {
  const six = draftToGuardrails(
    draftWith(USDC, "12.5", "100"),
    0n,
    facts({ [`0x${USDC.toString(16)}`]: 6 })
  )
  assert.equal(six.tokenRules[0].maxPerTx, 12_500_000n)
  assert.equal(six.tokenRules[0].maxPerWindow, 100_000_000n)
  const t18 = E2E_SEPOLIA.tokens.tUSD
  const eighteen = draftToGuardrails(
    draftWith(t18, "10", "50"),
    0n,
    facts({ [`0x${t18.toString(16)}`]: 18 })
  )
  assert.equal(eighteen.tokenRules[0].maxPerTx, 10n * 10n ** 18n)
  assert.equal(eighteen.tokenRules[0].maxPerWindow, 50n * 10n ** 18n)
})

test("a token whose decimals could not be read gives a plain error, never a request for decimals", () => {
  assert.throws(
    () => draftToGuardrails(draftWith(USDC, "1", "2"), 0n, facts({})),
    (e: Error) => {
      assert.match(e.message, /couldn’t read USDC’s details/)
      assert.doesNotMatch(e.message, /decimals/i)
      return true
    }
  )
})

test("typed amounts that don’t fit the token say so in plain words", () => {
  const f = facts({ [`0x${USDC.toString(16)}`]: 6 })
  assert.throws(
    () => draftToGuardrails(draftWith(USDC, "0.0000001", "5"), 0n, f),
    /at most 6 digits after the point/
  )
  assert.throws(
    () => draftToGuardrails(draftWith(USDC, "abc", "5"), 0n, f),
    /enter the most per payment as a number/
  )
  assert.throws(
    () => draftToGuardrails(draftWith(USDC, "", "5"), 0n, f),
    /enter the most per payment as a number/
  )
  const day = draftToGuardrails(draftWith(USDC, "1", "5"), 0n, f)
  assert.equal(day.windowBlocks, BLOCKS_PER_DAY)
  assert.throws(
    () => draftToGuardrails({ ...draftWith(USDC, "1", "x") }, 0n, f),
    /most per day as a number/
  )
})

test("bad addresses are refused in plain words", () => {
  const f = facts({})
  const d = draftWith(USDC, "1", "2")
  d.rules[0].token = ""
  assert.throws(() => draftToGuardrails(d, 0n, f), /Pick a token for limit 1/)
  d.rules[0].token = "0xzz"
  assert.throws(() => draftToGuardrails(d, 0n, f), /token address isn’t valid/)
  const r = {
    ...draftWith(USDC, "1", "2"),
    enforceAllowlist: true,
    recipients: ["hello"],
  }
  assert.throws(
    () => draftToGuardrails(r, 0n, facts({ [`0x${USDC.toString(16)}`]: 6 })),
    /Recipient 1 isn’t a valid wallet address/
  )
})

test("the period reads as a plain word", () => {
  assert.equal(perPeriod(BLOCKS_PER_DAY.toString()), "per day")
  assert.equal(perPeriod(BLOCKS_PER_HOUR.toString()), "per hour")
  assert.equal(perPeriod((7n * BLOCKS_PER_DAY).toString()), "per week")
  assert.equal(perPeriod((3n * BLOCKS_PER_DAY).toString()), "every 3 days")
  assert.equal(windowUnit(BLOCKS_PER_DAY.toString()), "day")
})

test("the summary uses the period and token names, with no block counts", () => {
  const d = {
    ...defaultDraft(),
    rules: [{ token: "0x1", perTx: "10", perWindow: "50" }],
  }
  const lines = describeDraft(d, () => "tUSD", "Agent 1")
  const text = lines.map((l) => `${l.label}: ${l.text}`).join("\n")
  assert.match(text, /tUSD: Max 10 tUSD per payment, and max 50 tUSD per day\./)
  assert.match(text, /Max 10 payments Agent 1 can make per day\./)
  assert.match(text, /Agent 1 stops paying after 30 days\./)
  assert.doesNotMatch(text, /block|STRK20|allowlist|Authorization/i)
})

test("known tokens: Sepolia carries decimals only where the source settles them; the others are read on-chain", () => {
  const list = knownTokens(
    "SN_SEPOLIA",
    `0x${E2E_SEPOLIA.registry.toString(16)}`
  )
  assert.equal(list.find((t) => t.symbol === "tUSD")?.decimals, 18)
  assert.equal(list.find((t) => t.symbol === "tBTC")?.decimals, 18)
  assert.equal(list.find((t) => t.symbol === "tvUSD")?.decimals, undefined)
  assert.equal(
    findKnownToken(
      "SN_SEPOLIA",
      `0x${E2E_SEPOLIA.registry.toString(16)}`,
      `0x${E2E_SEPOLIA.tokens.tBTC.toString(16)}`
    )?.symbol,
    "tBTC"
  )
  assert.ok(
    knownTokens("SN_MAIN", "").some(
      (t) => t.symbol === "USDC" && t.address === USDC
    )
  )
})

test("reading a token: decimals and symbol (short string and ByteArray forms)", () => {
  assert.equal(parseDecimals(["0x6"]), 6)
  assert.equal(parseDecimals(["0x12"]), 18)
  assert.equal(parseDecimals(["0x1000"]), undefined)
  assert.equal(decodeCairoString(["0x55534443"]), "USDC")
  // ByteArray "USDC": no full words, pending word "USDC", pending length 4
  assert.equal(decodeCairoString(["0x0", "0x55534443", "0x4"]), "USDC")
  assert.equal(decodeCairoString(["0x0", "0x0", "0x0"]), undefined)
})

test("labels name the token and the period", () => {
  assert.equal(maxPerPayment("tUSD"), "Max tUSD per payment")
  assert.equal(maxPerPayment(), "Max amount per payment")
  assert.equal(
    maxPerPeriod(BLOCKS_PER_DAY.toString(), "tUSD"),
    "Max tUSD per day"
  )
  assert.equal(maxPerPeriod(BLOCKS_PER_HOUR.toString()), "Max amount per hour")
  assert.equal(periodLength(BLOCKS_PER_DAY.toString()), "every 24 hours")
  assert.equal(periodAdj(BLOCKS_PER_DAY.toString()), "daily")
  assert.equal(periodAdj((7n * BLOCKS_PER_DAY).toString()), "weekly")
})

test("limits for all tokens are dollars, stored as USDC base units (6 decimals)", () => {
  const d = { ...defaultDraft(), enforceAllowlist: false, usdcPerTx: "100", usdcPerWindow: "$250.5" }
  const g = draftToGuardrails(d, 0n, facts({}))
  assert.equal(g.usdcMaxPerTx, 100_000_000n)
  assert.equal(g.usdcMaxPerWindow, 250_500_000n)
  assert.deepEqual(g.tokenRules, [])
  // Empty: no limits for all tokens.
  const none = draftToGuardrails({ ...d, usdcPerTx: "", usdcPerWindow: "" }, 0n, facts({}))
  assert.equal(none.usdcMaxPerTx, undefined)
  // Plain-word errors, never decimals.
  const err = (over: object) => {
    try {
      draftToGuardrails({ ...d, ...over }, 0n, facts({}))
      return "no error"
    } catch (e) {
      return (e as Error).message
    }
  }
  assert.match(err({ usdcPerWindow: "" }), /fill in both/)
  assert.match(err({ usdcPerTx: "300" }), /can’t be more than/)
  assert.match(err({ usdcPerTx: "0", usdcPerWindow: "0" }), /above \$0/)
  assert.match(err({ usdcPerTx: "1.1234567" }), /at most 6 digits/)
  assert.doesNotMatch(err({ usdcPerTx: "1.1234567" }), /decimal/i)
})

test("limits for all tokens: labels name the agent and the period, the summary says USDC", () => {
  assert.equal(usdcPerPaymentLabel("Agent 1"), "Max $ per payment for Agent 1")
  assert.equal(usdcPerPeriodLabel(BLOCKS_PER_DAY.toString(), "Agent 1"), "Max $ per day for Agent 1")
  const d = { ...defaultDraft(), usdcPerTx: "100", usdcPerWindow: "250" }
  const lines = describeDraft(d, undefined, "Agent 1")
  const all = lines.find((l) => l.label === "All tokens")
  assert.ok(all)
  assert.match(all!.text, /Max \$100 per payment, and max \$250 per day/)
  assert.ok(!lines.some((l) => l.label === "Tokens" && l.tone === "warn"))
  // With nothing set, the summary warns that the agent can't spend.
  const empty = describeDraft(defaultDraft(), undefined, "Agent 1")
  assert.ok(empty.some((l) => l.label === "Tokens" && l.tone === "warn"))
  // A token's own limit says it replaces the limits for all tokens.
  const withRule = describeDraft({ ...d, rules: [{ token: `0x${USDC.toString(16)}`, perTx: "5", perWindow: "10" }] }, () => "USDC", "Agent 1")
  assert.ok(withRule.some((l) => /replaces the limits for all tokens for USDC/.test(l.text)))
})
