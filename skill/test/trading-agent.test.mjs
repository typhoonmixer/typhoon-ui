// The agent under trading rules, before anything is proven: which markets it has the registry
// refresh, which trades it refuses, and the owner's approval link for a buy the rules hold back.
// The derive (contracts/src/trading.cairo) decides; these only spare a proof that would fail.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TyphoonAgent } from "../typhoon-agentic-wallet/scripts/agent.js";
import { tradeApprovalLink } from "../typhoon-agentic-wallet/scripts/approvals.js";
import { ONE_X128, TyphoonError } from "../typhoon-agentic-wallet/scripts/guardrails.js";
import { checkPayment, limitsReport, tradingReport } from "../typhoon-agentic-wallet/scripts/limits.js";
import { computeIdentityKey, stateSlotId } from "../typhoon-agentic-wallet/scripts/crypto.js";
import { PENDING_BUY, PENDING_NONE, defaultTradingRules, freshRecord, tradingView } from "../typhoon-agentic-wallet/scripts/trading.js";

const USDC = 0x0c0cn;
const WBTC = 0x0b7cn;
const ETH = 0x0e7en;
const STRK = 0x057bn;
const ADAPTER = 0x0ad4n;
const NOW = 1_800_000_000n;

const policy = {
    expiryBlock: 0n,
    windowBlocks: 1000n,
    maxTxsPerWindow: 0,
    allowWithdraw: false,
    enforceAllowlist: true,
    tokenRules: [{ token: USDC, maxPerTx: 10_000_000n, maxPerWindow: 10_000_000n }],
    recipients: [],
    protocols: [ADAPTER],
};
const rules = { ...defaultTradingRules(1_000_000_000n), tokens: [WBTC], auto: true, autoMaxUsd: 50_000_000n };
const trade = { usdc: USDC, usdcDecimals: 6, rules, now: NOW, record: freshRecord(rules, NOW), fill: 0n };
const swap = (tokenIn, tokenOut, amountIn) => ({
    outflows: [{ token: tokenIn, amount: amountIn }],
    recipients: [],
    withdraws: false,
    interaction: { adapter: ADAPTER, tokenIn, amountIn, tokenOut, minOut: 1n },
});

test("a trade is held to the trading rules, not to the token rules", () => {
    const state = { lastBlock: 0n, txCount: 0, spent: [] };
    // $100 of USDC: above the token rule, but a buy's input is not spent.
    checkPayment(policy, state, 10n, { ...swap(USDC, WBTC, 100_000_000n), trade });
    assert.throws(() => checkPayment(policy, state, 10n, swap(USDC, WBTC, 100_000_000n)), /TY_MAX_PER_TX_EXCEEDED|TY_TOKEN_NOT_ALLOWED/);
    // A sale back to USDC, and nothing else.
    checkPayment(policy, state, 10n, { ...swap(WBTC, USDC, 5n), trade });
    assert.throws(() => checkPayment(policy, state, 10n, { ...swap(WBTC, ETH, 5n), trade }), /TY_NOT_A_TRADE/);
    // Nothing else leaves with a trade: no payment, no withdrawal (allowed or not on their own).
    const open = { ...policy, allowWithdraw: true, enforceAllowlist: false };
    const paying = { ...swap(USDC, WBTC, 100_000_000n), trade, outflows: [{ token: USDC, amount: 101_000_000n }], recipients: [0xb0bn] };
    assert.throws(() => checkPayment(open, state, 10n, paying), /TY_NOT_A_TRADE/);
    assert.throws(() => checkPayment(open, state, 10n, { ...paying, withdraws: true }), /TY_NOT_A_TRADE/);
    assert.throws(() => checkPayment(open, state, 10n, { ...swap(WBTC, USDC, 5n), trade, recipients: [0xb0bn] }), /TY_NOT_A_TRADE/);
});

/** A stand-in for the agent's chain reads. */
function agentWith({ markets, approval, strkStale = false }) {
    const agent = Object.create(TyphoonAgent.prototype);
    agent.vault = 0x7a17n;
    agent.registry = 0x5e9n;
    agent.cfg = {
        appUrl: "https://app.example/",
        provider: { callContract: async () => [STRK, 9_500_000_000_000_000_000n, 0x77n] },
    };
    agent.reader = {
        marketOf: async (token) => ({ markX128: markets.get(token) ?? 0n, needsRefresh: !markets.has(token) }),
        priceOf: async () => ({ priceX128: ONE_X128, needsRefresh: strkStale }),
    };
    agent.tradeApproval = async () => ({ usable: approval });
    return agent;
}
const buyPlan = (usd) => ({ status: { provingBlock: 100n }, payment: swap(USDC, WBTC, usd) });

test("markets the derive reads are refreshed first: the traded token, every position, the fee's price", async () => {
    const agent = agentWith({ markets: new Map(), strkStale: true });
    // The fee token (STRK) is booked at its kept price: a price refresh, never a market one (TY-36).
    assert.deepEqual(await agent.checkTradingRules(buyPlan(1_000_000n), trade), { markets: [WBTC], prices: [STRK] });
    const position = (token) => ({ token, qty: 1n, cost: 1n, openedAt: NOW, entryX128: ONE_X128, stopX128: 0n, peakX128: ONE_X128, depthUsd: 0n });
    const held = { ...trade, record: { ...trade.record, positions: [position(ETH)] } };
    const fresh = agentWith({ markets: new Map([[WBTC, ONE_X128]]) });
    assert.deepEqual(await fresh.checkTradingRules(buyPlan(1_000_000n), held), { markets: [ETH], prices: [] });
    // Only the fee's price is stale: it alone is refreshed, as a price.
    const feeOnly = agentWith({ markets: new Map([[WBTC, ONE_X128]]), strkStale: true });
    assert.deepEqual(await feeOnly.checkTradingRules(buyPlan(1_000_000n), trade), { markets: [], prices: [STRK] });
    // A held STRK position's market refresh keeps its price too: no second call for it.
    const heldStrk = { ...trade, record: { ...trade.record, positions: [position(STRK)] } };
    assert.deepEqual(await agentWith({ markets: new Map([[WBTC, ONE_X128]]), strkStale: true }).checkTradingRules(buyPlan(1_000_000n), heldStrk), { markets: [STRK], prices: [] });
});

test("the guardrails check sends the fee's price to refresh_price and the markets to refresh_market", async () => {
    const agent = agentWith({ markets: new Map(), strkStale: true });
    agent.readGuardrails = async () => ({ policy, state: { lastBlock: 0n, txCount: 0, spent: [] }, trading: trade.record });
    agent.tradingAt = async () => trade;
    assert.deepEqual(await agent.checkGuardrails(buyPlan(1_000_000n)), { refreshPrices: [STRK], refreshMarkets: [WBTC] });
    // Everything fresh: nothing to relay before proving.
    const fresh = agentWith({ markets: new Map([[WBTC, ONE_X128]]) });
    fresh.readGuardrails = agent.readGuardrails;
    fresh.tradingAt = agent.tradingAt;
    assert.deepEqual(await fresh.checkGuardrails(buyPlan(1_000_000n)), { refreshPrices: [], refreshMarkets: [] });
});

test("a buy above what the agent may do alone needs its owner's approval, with the link", async () => {
    const markets = new Map([[WBTC, 60_000n * ONE_X128 / 100n]]);
    assert.deepEqual(await agentWith({ markets }).checkTradingRules(buyPlan(10_000_000n), trade), { markets: [], prices: [] });
    const plan = buyPlan(80_000_000n);
    await assert.rejects(agentWith({ markets }).checkTradingRules(plan, trade), (e) => {
        assert.equal(e.code, "TY_APPROVAL_REQUIRED");
        assert.match(e.approvalLink, /^https:\/\/app\.example\/#\/approve\?t=/);
        assert.deepEqual(e.approval, { token: WBTC, maxUsdc: 80_000_000n, reason: "TY_APPROVAL_REQUIRED" });
        return true;
    });
    // With the owner's approval stored, it goes through.
    assert.deepEqual(await agentWith({ markets, approval: { n: 0n } }).checkTradingRules(plan, trade), { markets: [], prices: [] });
    // A token off the list is refused outright.
    await assert.rejects(agentWith({ markets: new Map([[ETH, ONE_X128]]) }).checkTradingRules({ ...plan, payment: swap(USDC, ETH, 1_000_000n) }, trade), /TY_TOKEN_NOT_TRADABLE/);
    // A refusal from the proof itself carries the link too.
    const proofError = agentWith({ markets }).withTradeApproval(new TyphoonError("TY_DAILY_LOSS_CAP"), { buy: { token: WBTC, usd: 5_000_000n } });
    assert.match(proofError.approvalLink, /#\/approve\?t=/);
});

test("under no-withdrawals, the agent only trades", async () => {
    const pay = { status: { provingBlock: 100n }, payment: { outflows: [{ token: USDC, amount: 1n }], recipients: [0x0b0bn], withdraws: false } };
    await assert.rejects(agentWith({ markets: new Map() }).checkTradingRules(pay, trade), /TY_TRADING_ONLY/);
});

test("the approval link names the vault, the token and the most it may cost", () => {
    const link = tradeApprovalLink("https://app.example/#/agents", { vault: 0x7a17n, token: WBTC, maxUsdc: 25_000_000n, reason: "TY_LOSS_STREAK_PAUSE" });
    const body = JSON.parse(Buffer.from(link.split("?t=")[1], "base64url").toString("utf8"));
    assert.deepEqual(body, { v: "0x7a17", t: "0xb7c", m: "25000000", why: "TY_LOSS_STREAK_PAUSE" });
});

test("the limits report says where the agent stands", () => {
    const view = tradingView(trade.record, rules, NOW, new Map(), 6, 0n);
    const report = tradingReport({ view, now: NOW });
    assert.deepEqual(report.tokens, { allowed: ["0xb7c"] });
    assert.equal(report.buysNeedApproval, "above 50000000");
    assert.equal(report.equity, "1000000000");
    assert.equal(report.dailyCap, "80000000");
    assert.equal(report.mustSellFirst, false);
    assert.equal(typeof limitsReport, "function");
});

test("the agent books its last trade at what it really brought before judging the next one (TY-43)", async () => {
    // A $100 WBTC buy at $2, booked at its minimum (48: $96) until the next transaction; the
    // market paid 51 ($102).
    const bought = {
        ...trade.record,
        lastAt: NOW - 60n,
        pending: { kind: PENDING_BUY, token: WBTC, amount: 48n, tracked: 0n, booked: 0n, cost: 0n },
        positions: [{ token: WBTC, qty: 48n, cost: 100_000_000n, openedAt: NOW - 60n, entryX128: 2_000_000n * ONE_X128, stopX128: 0n, peakX128: 2_000_000n * ONE_X128, depthUsd: 0n }],
    };
    const agent = agentWith({ markets: new Map([[WBTC, 2_000_000n * ONE_X128]]) });
    agent.viewingKey = 0x1234n;
    agent.cfg.provider.getBlockWithTxHashes = async () => ({ timestamp: Number(NOW) });
    agent.reader.getGuardrailsSavedAt = async () => NOW - 3_600n;
    agent.reader.getPriceOracle = async () => ({ usdc: USDC, usdcDecimals: 6 });
    const asked = [];
    agent.reader.getTradeFill = async (slotId, block) => {
        asked.push({ slotId, block });
        return 51n;
    };
    const s = { provingBlock: 100n, agentTransactions: 3n };
    const t = await agent.tradingAt(s, { ...policy, trading: rules }, bought);
    // The fill its settle wrote under the record's own slot (the third record: index 2), read at
    // the proving block, as the derive reads it.
    assert.deepEqual(asked, [{ slotId: stateSlotId(computeIdentityKey(agent.vault, agent.viewingKey, agent.registry), 2n), block: 100 }]);
    assert.equal(t.fill, 51n);
    // Worth $102 at the mark: a $10 add goes through on its own, as the proof lets it.
    assert.deepEqual(await agent.checkTradingRules(buyPlan(10_000_000n), t), { markets: [], prices: [] });
    // Seen at its minimum, the position looked $4 down and every add was refused.
    await assert.rejects(agent.checkTradingRules(buyPlan(10_000_000n), { ...t, fill: 48n }), /TY_AVERAGING_DOWN/);
    // Nothing pending: nothing to read.
    asked.length = 0;
    const settled = await agent.tradingAt(s, { ...policy, trading: rules }, { ...bought, pending: { ...bought.pending, kind: PENDING_NONE } });
    assert.deepEqual(asked, []);
    assert.equal(settled.fill, 0n);
});
