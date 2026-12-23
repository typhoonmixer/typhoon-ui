import assert from "node:assert/strict"
import { test } from "node:test"
import { findKnownToken, quoteToken, tradingTokens } from "../src/lib/typhoon/networks.ts"
import { defaultTradingDraft, rulesToTradingDraft, tradingDraftToRules } from "../src/lib/typhoon/trading.ts"
import { rankTradingTokens, selectTokenList } from "../src/lib/typhoon/trading-defaults.ts"

const tokens = tradingTokens("SN_MAIN", "")
const symbol = (address: string) => findKnownToken("SN_MAIN", "", address)?.symbol
const rows = tokens.slice(0, 8).map(({ address }, i) => ["0x" + address.toString(16), i])

test("rank by Starknet trading volume, including real zeroes but never unknown addresses or native USDC", () => {
  const defaults = rankTradingTokens([
    ...rows.toReversed(),
    ["0x" + quoteToken("SN_MAIN", "")!.toString(16), 123456],
    ["0x1234", 1e10],
    [rows[0][0], null],
    ["invalid", 900],
  ])
  assert.equal(defaults.source, "volume")
  assert.deepEqual(defaults.allow.map(BigInt), [7, 6, 5].map((i) => tokens[i].address))
  assert.deepEqual(defaults.block.map(BigInt), [0, 1, 2, 3].map((i) => tokens[i].address))
  const changed = rankTradingTokens(rows.map(([a, n]) => [a, 10 - Number(n)]))
  assert.deepEqual(changed.allow.map(BigInt), [0, 1, 2].map((i) => tokens[i].address))
  assert.deepEqual(changed.block.map(BigInt), [7, 6, 5, 4].map((i) => tokens[i].address))
})

test("missing or invalid markets never count as zero, and insufficient data uses the dated snapshot", () => {
  for (const data of [null, {}, [], rows.slice(0, 6), rows.map(([a]) => [a, 0]),
    [...rows.slice(0, 6), [rows[6][0], -1], [rows[7][0], NaN], [rows[4][0], 54]]]) {
    const defaults = rankTradingTokens(data)
    assert.equal(defaults.source, "snapshot")
    assert.deepEqual(defaults.allow.map(symbol), ["STRK", "ETH", "USDC.e"])
    assert.deepEqual(defaults.block.map(symbol), ["dreams", "LBTC", "mRe7BTC", "mRe7YIELD"])
  }
})

test("each draft remembers edits to each mode, including clearing a list, and saves only the active mode", () => {
  const defaults = rankTradingTokens(rows)
  const draft = defaultTradingDraft()
  draft.tokens = [...defaults.allow]
  draft.tokens.pop()
  selectTokenList(draft, "block", defaults)
  assert.deepEqual(draft.tokens, defaults.block)
  draft.tokens.splice(0)
  const unrestricted = tradingDraftToRules(draft)
  assert.equal(unrestricted.blockList, true)
  assert.deepEqual(unrestricted.tokens, [])
  assert.equal(unrestricted.auto, false)
  selectTokenList(draft, "allow", defaults)
  const restricted = tradingDraftToRules(draft)
  assert.equal(restricted.blockList, false)
  assert.deepEqual(restricted.tokens, defaults.allow.slice(0, 2).map(BigInt))
  draft.tokens = []
  selectTokenList(draft, "block", defaults)
  assert.deepEqual(draft.tokens, [])
  selectTokenList(draft, "allow", defaults)
  assert.throws(() => tradingDraftToRules(draft), /add the tokens/)
  assert.equal(defaults.block.length, 4)
})

test("reopening saved settings preserves the exact list even after the ranking changes", () => {
  const defaults = rankTradingTokens(rows)
  for (const blockList of [false, true]) {
    const saved = tradingDraftToRules({ ...defaultTradingDraft(), list: blockList ? "block" : "allow",
      tokens: blockList ? [] : ["0x1234"] })
    const draft = rulesToTradingDraft(saved)
    selectTokenList(draft, blockList ? "allow" : "block", defaults)
    assert.deepEqual(draft.tokens, blockList ? defaults.allow : defaults.block)
    selectTokenList(draft, blockList ? "block" : "allow", defaults)
    assert.deepEqual(tradingDraftToRules(draft), saved)
  }
})
