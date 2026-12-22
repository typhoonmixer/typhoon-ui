// The trading rules' "Add a token" list: the supported mainnet tokens, and the quote token left out.
import assert from "node:assert/strict"
import test from "node:test"
import {
  E2E_SEPOLIA,
  MAINNET_DEPTH_POOL_TOKENS,
  findKnownToken,
  isQuoteToken,
  knownTokens,
  quoteToken,
  tradingTokens,
} from "../src/lib/typhoon/networks.ts"
import { MAINNET } from "../src/lib/typhoon/core/index.ts"

const SEPOLIA_REGISTRY = `0x${E2E_SEPOLIA.registry.toString(16)}`

// The 12 mainnet tokens with a live Ekubo depth pool against USDC.
const DEPTH_POOLS: [string, bigint][] = [
  ["STRK", 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn],
  ["ETH", 0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7n],
  ["USDT", 0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8n],
  ["dreams", 0x04fcaf2a7b4a072fe57c59beee807322d34ed65000d78611c909a46fead07fb1n],
  ["EKUBO", 0x075afe6402ad5a5c20dd25e10ec3b3986acaa647b77e4ae24b0cbc9a54a27a87n],
  ["LBTC", 0x036834a40984312f7f7de8d31e3f6305b325389eaeea5b1c0664b2fb936461a4n],
  ["mRe7BTC", 0x04e4fb1a9ca7e84bae609b9dc0078ad7719e49187ae7e425bb47d131710eddacn],
  ["mRe7YIELD", 0x04be8945e61dc3e19ebadd1579a6bd53b262f51ba89e6f8b0c4bc9a7e3c633fcn],
  ["USDC.e", 0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8n],
  ["USDU", 0x02f94539f80158f9a48a7acf3747718dfbec9b6f639e2742c1fb44ae7ab5aa04n],
  ["USN", 0x01e6545cab7ba4ac866768ba5e1bd540893762286ed3fea7f9c02bfa147e135bn],
  ["ZEC", 0x05ce53b9b68fb8e9ecab9283a96d97948914733fd6ed8d9a53a276a419497841n],
]

test("trading picker: mainnet offers all 12 depth-pool tokens, by symbol and address", () => {
  assert.deepEqual(
    MAINNET_DEPTH_POOL_TOKENS.map((t) => [t.symbol, t.address]),
    DEPTH_POOLS
  )
  const list = tradingTokens("SN_MAIN", "")
  for (const [symbol, address] of DEPTH_POOLS) {
    const hit = list.find((k) => k.address === address)
    assert.ok(hit, `${symbol} is offered`)
    assert.equal(hit.symbol, symbol)
  }
  // No address twice.
  assert.equal(new Set(list.map((k) => k.address)).size, list.length)
})

test("trading picker: the quote token (USDC) is never offered on mainnet, the spending list keeps it", () => {
  const list = tradingTokens("SN_MAIN", "")
  assert.ok(!list.some((k) => k.address === MAINNET.USDC))
  assert.ok(!list.some((k) => k.symbol === "USDC"))
  assert.ok(knownTokens("SN_MAIN", "").some((k) => k.address === MAINNET.USDC))
  // USDC.e is a different token and stays.
  assert.ok(list.some((k) => k.symbol === "USDC.e"))
})

test("quote token: matched by normalized address, on mainnet and on the Sepolia deployment", () => {
  assert.equal(quoteToken("SN_MAIN", ""), MAINNET.USDC)
  assert.ok(isQuoteToken("SN_MAIN", "", "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb"))
  assert.ok(isQuoteToken("SN_MAIN", "", "  0x33068F6539F8E6E6B131E6B2B814E6C34A5224BC66947C47DAB9DFEE93B35FB "))
  assert.ok(isQuoteToken("SN_MAIN", "", MAINNET.USDC))
  assert.ok(!isQuoteToken("SN_MAIN", "", "0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8"))
  assert.ok(!isQuoteToken("SN_MAIN", "", "not an address"))
  assert.ok(!isQuoteToken("SN_MAIN", "", ""))
  assert.equal(quoteToken("SN_SEPOLIA", SEPOLIA_REGISTRY), E2E_SEPOLIA.tokens.tUSD)
  assert.ok(isQuoteToken("SN_SEPOLIA", SEPOLIA_REGISTRY, `0x${E2E_SEPOLIA.tokens.tUSD.toString(16)}`))
  assert.equal(quoteToken("SN_SEPOLIA", "0x1"), undefined)
  assert.ok(!isQuoteToken("SN_SEPOLIA", "0x1", `0x${E2E_SEPOLIA.tokens.tUSD.toString(16)}`))
})

test("trading picker: Sepolia keeps its list without tUSD, and names the added mainnet tokens", () => {
  const list = tradingTokens("SN_SEPOLIA", SEPOLIA_REGISTRY)
  assert.deepEqual(
    list.map((k) => k.symbol),
    ["tBTC", "STRK", "tvUSD"]
  )
  assert.deepEqual(tradingTokens("SN_SEPOLIA", "0x1"), [])
  assert.equal(findKnownToken("SN_MAIN", "", "0x05ce53b9b68fb8e9ecab9283a96d97948914733fd6ed8d9a53a276a419497841")?.symbol, "ZEC")
  assert.equal(findKnownToken("SN_MAIN", "", "0x4fcaf2a7b4a072fe57c59beee807322d34ed65000d78611c909a46fead07fb1")?.symbol, "dreams")
})
