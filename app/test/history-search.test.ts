import assert from "node:assert/strict"
import { test } from "node:test"
import { matchesHistory } from "../src/lib/history-search.ts"
import type { AgentTx } from "../src/lib/typhoon/history.ts"

const tx: AgentTx = {
  n: 1, block: 200, kind: "app", adapter: 42n, hash: "0xabc", out: [{token: 1n, amount: 10n}], back: [2n],
}
const match = (query: string, row = tx) =>
  matchesHistory(row, query, (id) => id === 1n ? "ETH" : "USDC", (id) => id === 42n ? "Ekubo" : undefined)

test("history search includes the app, both sides of a swap and its receipt", () => {
  for (const term of [" eKUbo ", "eth", "USDC", "0xAbC", " "]) assert.ok(match(term))
  assert.equal(match("AVNU"), false)
})

test("matches withdrawals by public address and handles private payments without recipients", () => {
  const payment: AgentTx = { n: 2, block: 2, kind: "private", out: [], back: [] }
  assert.ok(match("private payment", payment))
  assert.equal(match("0x10", payment), false)
  assert.ok(match("0x10", { ...payment, kind: "wallet", to: 16n }))
})
