// Real-world delivery times (all 7 Laso services) and the fund-progress helpers: Base USDC log
// parsing, chunked and fallback log reads, bridge-out detection and which burns are still bridging.
import assert from "node:assert/strict"
import test from "node:test"

import { BRIDGE_STEP_NOTE, SERVICES } from "../src/lib/typhoon/core/services.ts"
import {
  LASO_PAY_TO,
  TRANSFER_TOPIC,
  type BaseTransfer,
  type BridgeBurn,
  parseTransferLog,
  pendingBridges,
  readBaseTransfers,
  timeAgo,
} from "../src/lib/typhoon/fund-progress.ts"

const EXPECTED: Record<string, string> = {
  "usa-card": "~7-10 seconds",
  "intl-card": "Up to 24 hours (manual fulfillment by Laso; can take longer on weekends)",
  "gift-cards": "Instant",
  subscriptions: "Immediate top-up on Base (after one-time ID check)",
  "venmo-paypal": "~2 minutes once dispatched (after one-time ID check)",
  bank: "1-2 business days (after one-time ID check)",
  "debit-payouts": "Instant claim link; pushed once recipient enters card details",
}

test("all 7 Laso services carry their delivery time and a fulfillment label, without em dashes", () => {
  assert.equal(SERVICES.length, 7)
  for (const s of SERVICES) {
    assert.equal(s.deliveryTime, EXPECTED[s.id], s.id)
    assert.ok(s.fulfillmentLabel.length > 0, s.id)
    for (const text of [s.deliveryTime, s.fulfillmentLabel, s.name, s.description]) assert.ok(!text.includes("\u2014"), s.id)
  }
  assert.ok(!BRIDGE_STEP_NOTE.includes("\u2014"))
  assert.match(BRIDGE_STEP_NOTE, /Starknet/)
  assert.match(BRIDGE_STEP_NOTE, /Base/)
  assert.match(BRIDGE_STEP_NOTE, /CCTP/)
})

test("Laso's payee is the one the skill pins", async () => {
  const { readFileSync } = await import("node:fs")
  const laso = readFileSync(new URL("../../skill/typhoon-agentic-wallet/scripts/laso.js", import.meta.url), "utf8")
  const m = laso.match(/PAY_TO:\s*"(0x[0-9a-fA-F]{40})"/)
  assert.ok(m)
  assert.equal(LASO_PAY_TO.toLowerCase(), m![1].toLowerCase())
})

const topic = (a: string) => "0x" + BigInt(a).toString(16).padStart(64, "0")
const WALLET = "0x2bf17a9ca425f4f35817ad15640938d7df95a1d9"

test("a USDC Transfer log parses to from, to, amount, block and time", () => {
  const t = parseTransferLog({
    topics: [TRANSFER_TOPIC, topic(WALLET), topic(LASO_PAY_TO)],
    data: "0x" + (125_500_000n).toString(16),
    blockNumber: "0x100",
    blockTimestamp: "0x6b2a6ee4",
    transactionHash: "0xabc",
  })
  assert.deepEqual(t, {
    hash: "0xabc",
    block: 256,
    time: 0x6b2a6ee4,
    from: WALLET,
    to: LASO_PAY_TO.toLowerCase(),
    amount: 125_500_000n,
  })
  assert.equal(parseTransferLog({ topics: ["0x01"], data: "0x", blockNumber: "0x1", transactionHash: "0x0" }), undefined)
})

/** A fake Base node: answers eth_blockNumber, and eth_getLogs per the given rule. */
function fakeNode(rule: (url: string, from: number, to: number) => "ok" | "refuse", log?: object) {
  const calls: { url: string; from: number; to: number }[] = []
  const send = (async (url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { method: string; params: { fromBlock: string; toBlock: string }[] }
    if (body.method === "eth_blockNumber") return new Response(JSON.stringify({ result: "0x100000" }))
    const from = Number(BigInt(body.params[0].fromBlock))
    const to = Number(BigInt(body.params[0].toBlock))
    calls.push({ url, from, to })
    if (rule(url, from, to) === "refuse")
      return new Response(JSON.stringify({ error: { code: -32011, message: "request limit reached" } }))
    return new Response(JSON.stringify({ result: log ? [{ ...(log as object), blockNumber: "0x" + to.toString(16) }] : [] }))
  }) as unknown as typeof fetch
  return { send, calls }
}

test("log reads are split into chunks no larger than the chunk size", async () => {
  const node = fakeNode(() => "ok")
  const r = await readBaseTransfers([TRANSFER_TOPIC], { send: node.send, lookback: 120_000, chunk: 50_000 })
  assert.equal(r.missed, 0)
  assert.equal(node.calls.length, 3)
  for (const c of node.calls) assert.ok(c.to - c.from + 1 <= 50_000)
  const covered = node.calls.map((c) => c.to - c.from + 1).reduce((a, b) => a + b, 0)
  assert.equal(covered, 120_001)
})

test("a node that refuses is followed by the next node, then by smaller ranges", async () => {
  // First node refuses everything; second refuses ranges over 20,000 blocks.
  const node = fakeNode((url, from, to) => (url.includes("mainnet.base.org") ? "refuse" : to - from + 1 > 20_000 ? "refuse" : "ok"))
  const r = await readBaseTransfers([TRANSFER_TOPIC], { send: node.send, lookback: 50_000, chunk: 50_000 })
  assert.equal(r.missed, 0)
  assert.ok(node.calls.some((c) => c.url.includes("publicnode")))
})

test("when no node serves the logs, the read resolves with missed chunks instead of throwing", async () => {
  const node = fakeNode(() => "refuse")
  const r = await readBaseTransfers([TRANSFER_TOPIC], { send: node.send, lookback: 10_000, chunk: 10_000, minChunk: 2_000 })
  assert.ok(r.missed > 0)
  assert.deepEqual(r.transfers, [])
  const down = (async () => {
    throw new Error("offline")
  }) as unknown as typeof fetch
  const r2 = await readBaseTransfers([TRANSFER_TOPIC], { send: down })
  assert.equal(r2.missed, 1)
})

const NOW = 1_800_000_000
const burn = (hash: string, over: Partial<BridgeBurn> = {}): BridgeBurn => ({
  hash,
  block: 100,
  time: NOW - 300,
  recipient: WALLET,
  amount: 10_000_000n,
  maxFee: 60_000n,
  ...over,
})
const mint = (amount: bigint, time: number): BaseTransfer => ({
  hash: "0xm" + time,
  block: 1,
  time,
  from: "0x" + "0".repeat(40),
  to: WALLET,
  amount,
})

test("a burn Circle minted is no longer bridging; one not minted is Bridging to Base", () => {
  const iris = new Map([
    ["0x1", { minted: true, attested: true }],
    ["0x2", { minted: false, attested: true }],
    ["0x3", { minted: false, attested: false }],
  ])
  const out = pendingBridges([burn("0x1"), burn("0x2"), burn("0x3")], iris, [], NOW)
  assert.deepEqual(
    out.map((b) => [b.hash, b.stage]).sort(),
    [
      ["0x2", "minting"],
      ["0x3", "attesting"],
    ]
  )
})

test("without Circle's answer, a matching mint on Base means the burn arrived", () => {
  const iris = new Map<string, undefined>([["0x1", undefined]])
  assert.equal(pendingBridges([burn("0x1")], iris, [mint(9_940_000n, NOW - 200)], NOW).length, 0)
  // A mint from before the burn, or an unrelated incoming transfer, does not count.
  assert.equal(pendingBridges([burn("0x1")], iris, [mint(9_940_000n, NOW - 3600)], NOW).length, 1)
  assert.equal(pendingBridges([burn("0x1")], iris, [{ ...mint(9_940_000n, NOW - 200), from: LASO_PAY_TO.toLowerCase() }], NOW).length, 1)
})

test("a burn still unminted after a day is no longer shown as bridging", () => {
  const iris = new Map([["0x1", { minted: false, attested: false }]])
  assert.equal(pendingBridges([burn("0x1", { time: NOW - 2 * 86400 })], iris, [], NOW).length, 0)
})

test("relative times read calmly", () => {
  assert.equal(timeAgo(NOW - 10, NOW), "just now")
  assert.equal(timeAgo(NOW - 300, NOW), "5 min ago")
  assert.equal(timeAgo(NOW - 7200, NOW), "2 h ago")
  assert.equal(timeAgo(NOW - 86400, NOW), "1 day ago")
})
