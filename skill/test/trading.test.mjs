import { decryptAgentRecord } from "../typhoon-agentic-wallet/scripts/limits.js";
// The trading guardrails (version 7) and the agent's trading record, pinned against the Cairo
// contracts' vectors (contracts/src/tests/test_vectors.cairo: trading_vectors), and the owner's
// Trading screen's summary. Generated from app/test/trading.test.ts: the skill's trading.js is
// app/src/lib/typhoon/core/trading.ts without its types.
import assert from "node:assert/strict";
import test from "node:test";
import { poseidon as poseidonHashMany } from "../typhoon-agentic-wallet/scripts/crypto.js";
import { ONE_X128, TyphoonError, decodeGuardrails, encodeGuardrails } from "../typhoon-agentic-wallet/scripts/guardrails.js";
import { PENDING_BUY, PENDING_NONE, PENDING_SELL, checkTrade, RECORD_MAX_LEN, decodeAgentRecord, decodeTradingRecord, defaultTradingRules, effectiveRules, encodeTradingRecord, encodeTradingRules, tighterRules, settlePending, tradeIntentHash, tradingView } from "../typhoon-agentic-wallet/scripts/trading.js";
const vectorPolicy = {
    expiryBlock: 0n,
    windowBlocks: 1000n,
    maxTxsPerWindow: 3,
    allowWithdraw: false,
    enforceAllowlist: true,
    tokenRules: [{ token: 0x05dcn, maxPerTx: 150n, maxPerWindow: 300n }],
    recipients: [0x0b0bn],
    recipientMaxUsdcPerTx: [20000000n],
    protocols: [0x0ad4n],
    usdcMaxPerTx: 100000000n,
    usdcMaxPerWindow: 250000000n,
    realWorld: [{ kind: 4, wallet: 0xca4dn, maxUsdcPerPurchase: 50000000n, autoMaxUsdc: 0n }],
};
const vectorRules = {
    blockList: false,
    tokens: [0x0b7cn, 0x05edn],
    noWithdrawals: true,
    auto: true,
    autoMaxUsd: 50000000n,
    coolOffSecs: 43200n,
    sizeUsd: 25000000n,
    sizeBps: 200,
    riskBps: 50,
    winsGrow: false,
    bankUsd: 1000000000n,
    exposureBps: 5_000,
    maxPositions: 3,
    noAdds: false,
    slippageBps: 300,
    dayLossUsd: 40000000n,
    dayLossBps: 800,
    dayStartSecs: 10_800,
    streakLosses: 3,
    streakPauseSecs: 1800n,
    reentrySecs: 1800n,
    reentrySameDay: true,
    drawdownBps: 1_500,
    restart: 1n,
    lateBps: 25_000,
    minLiquidityUsd: 25000000000n,
    stopBps: 500,
    stopRangeTenths: 15,
    breakevenBps: 1_000,
    trailStartBps: 2_000,
    trailBps: 1_000,
    timeStopSecs: 14400n,
    timeStopGainBps: 1_500,
    flatSecs: 1200n,
    flatBandBps: 500,
    maxHoldSecs: 432000n,
    drainBps: 2_000,
};
const x = (units) => units * ONE_X128;
const vectorRecord = {
    rules: vectorRules,
    day: 20833n,
    dayPnl: -12000000n,
    dayStartEquity: 990000000n,
    realized: -7000000n,
    hwm: 1010000000n,
    streak: 2,
    pausedUntil: 1800000100n,
    ddStopped: false,
    lastAt: 1800000000n,
    pending: { kind: 2, token: 0x0b7cn, amount: 10n, tracked: 9n, booked: 18000000n, cost: 20000000n },
    positions: [
        {
            token: 0x05edn,
            qty: 30n,
            cost: 60000000n,
            openedAt: 1799999950n,
            entryX128: x(2000000n),
            stopX128: x(1900000n),
            peakX128: x(2100000n),
            depthUsd: 30000000000n,
        },
    ],
    cooldowns: [{ token: 0x0b7cn, until: 1800001800n }],
};
/** Nothing pending: the view tests below are not about the last trade's fill. */
const noPending = { kind: PENDING_NONE, token: 0n, amount: 0n, tracked: 0n, booked: 0n, cost: 0n };
// test_vectors.cairo's spend state: block 100, one transaction, 100 of 0x05dc, $42.
const vectorState = [100n, 1n, 0x05dcn, 100n, 0n, 0n, 0n, 0n, 0n, 0n, 42000000n];
test("version 7 lays the trading rules out exactly as the contracts do", () => {
    const plaintext = encodeGuardrails({ ...vectorPolicy, trading: vectorRules });
    assert.equal(plaintext[0], 7n);
    assert.equal(plaintext.length, 75);
    assert.equal(poseidonHashMany(plaintext), 0x70ed7d5c71ab2e5bdc50e1d65d7eedcc984f5b5e7dac166687faf96640a260en);
    assert.deepEqual(decodeGuardrails(plaintext), { ...vectorPolicy, trading: vectorRules });
    // Without trading rules, version 6 as before.
    assert.equal(encodeGuardrails(vectorPolicy)[0], 6n);
    // One felt short, or one too many.
    assert.throws(() => decodeGuardrails(plaintext.slice(0, -1)), /TY_GUARDRAILS_(BAD_LEN|MALFORMED)/);
    assert.throws(() => decodeGuardrails([...plaintext, 0n]), /TY_GUARDRAILS_BAD_LEN/);
    assert.equal(tradeIntentHash(0x0b7cn), 0x3bca913f8d386b6a7faac4975a8793f5a204dac5e723e9d553c7435ca4943ean);
});
test("the trading record follows the spend state exactly as the derive writes it", () => {
    const felts = [...vectorState, ...encodeTradingRecord(vectorRecord)];
    assert.equal(felts.length, 11 + 16 + 34 + 1 + 8 + 1 + 2);
    assert.equal(poseidonHashMany(felts), 0x185ca25456ab086e9da2ae7eb8e7139e5e228775b0effc506091fb5eb693d9cn);
    const { state, trading } = decodeAgentRecord(felts);
    assert.equal(state.txCount, 1);
    assert.deepEqual(trading, vectorRecord);
    assert.equal(decodeAgentRecord(vectorState).trading, undefined);
    assert.throws(() => decodeTradingRecord([...encodeTradingRecord(vectorRecord), 0n]), /TY_STATE_MALFORMED/);
    assert.equal(RECORD_MAX_LEN, 142);
});
test("rules the derive would refuse are refused before saving", () => {
    const bad = (r) => () => encodeTradingRules({ ...vectorRules, ...r });
    assert.throws(bad({ bankUsd: 0n }), TyphoonError);
    assert.throws(bad({ maxPositions: 0 }), TyphoonError);
    assert.throws(bad({ maxPositions: 9 }), TyphoonError);
    assert.throws(bad({ slippageBps: 0 }), TyphoonError);
    assert.throws(bad({ slippageBps: 1_001 }), TyphoonError);
    assert.throws(bad({ coolOffSecs: 2592001n }), TyphoonError);
    assert.throws(bad({ stopBps: 0, stopRangeTenths: 0 }), TyphoonError); // risk sizing needs a stop
    assert.throws(bad({ streakPauseSecs: 0n }), TyphoonError);
    assert.throws(bad({ trailBps: 0 }), TyphoonError);
    assert.throws(bad({ tokens: [0x1n, 0x1n] }), TyphoonError);
    assert.throws(bad({ tokens: Array.from({ length: 13 }, (_, i) => BigInt(i + 1)) }), TyphoonError);
});
test("a looser save waits the cool-off; a tighter one applies at once", () => {
    const inForce = { ...defaultTradingRules(1000000000n), tokens: [0xan] };
    const looser = { ...inForce, auto: true, autoMaxUsd: 100000000n, maxPositions: 5, tokens: [0xan, 0xbn] };
    const during = effectiveRules(inForce, looser, 1000n, 1000n + 12n * 3600n - 1n);
    assert.deepEqual(during, inForce);
    assert.deepEqual(effectiveRules(inForce, looser, 1000n, 1000n + 12n * 3600n), looser);
    const tighter = { ...inForce, maxPositions: 1 };
    assert.deepEqual(effectiveRules(inForce, tighter, 1000n, 1000n), tighter);
    assert.deepEqual(tighterRules(inForce, { ...inForce, stopBps: 0 }).stopBps, inForce.stopBps);
    // Trading off waits too.
    assert.deepEqual(effectiveRules(inForce, undefined, 1000n, 1001n), inForce);
    assert.equal(effectiveRules(inForce, undefined, 1000n, 1000n + 12n * 3600n), undefined);
});
test("the Trading screen sums up where the agent stands", () => {
    const rules = { ...vectorRules, auto: false };
    const record = { ...vectorRecord, rules, day: (1800000500n - 10800n) / 86400n, pending: noPending };
    // 30 units at $1.80: $54 for $60, under the stop ($1.90).
    const view = tradingView(record, rules, 1800000500n, new Map([[0x05edn, { markX128: x(1800000n) }]]), 6, 0n);
    assert.equal(view.positions[0].valueUsd, 54000000n);
    assert.equal(view.positions[0].openPnl, -6000000n);
    assert.equal(view.positions[0].stopHit, "stop");
    assert.equal(view.locked, true);
    assert.equal(view.buysStopped, true);
    assert.equal(view.equity, 1000000000n - 7000000n - 6000000n);
    // $12 lost today plus $6 open: $18 of the $40 cap.
    assert.equal(view.dayCap, 40000000n);
    assert.equal(view.dayCapLeft, 22000000n);
    assert.equal(view.pausedUntil, undefined);
    assert.equal(view.buysNeedApproval, "mode");
    assert.equal(view.cooldowns.length, 1);
});
test("a restart in force starts the book over at the next transaction", () => {
    const stopped = { ...vectorRecord, ddStopped: true, rules: { ...vectorRules, restart: 1n }, pending: noPending };
    const rules = { ...vectorRules, restart: 2n };
    const now = 1800000500n;
    const marks = new Map([[0x05edn, { markX128: x(1800000n) }]]);
    const before = tradingView(stopped, { ...rules, restart: 1n }, now, marks, 6, 0n);
    assert.equal(before.ddStopped, true);
    assert.equal(checkTrade(before, { kind: "buy", token: 0x0b7cn, usd: 1000000n }, now).refuse, "TY_STOP_HIT");
    const after = tradingView(stopped, rules, now, marks, 6, 0n);
    assert.equal(after.restartPending, true);
    assert.equal(after.ddStopped, false);
    assert.equal(after.positions.length, 0);
    // -7 realized, -6 written off: the book starts over at $987.
    assert.equal(after.realized, -13000000n);
    assert.equal(after.hwm, 987000000n);
    assert.equal(after.pausedUntil, undefined);
});
test("a new bank moves the high and the day's start, with no gain or loss", () => {
    const rules = { ...vectorRules, stopBps: 0, breakevenBps: 0, trailBps: 0, timeStopSecs: 0n, flatSecs: 0n, maxHoldSecs: 0n, drainBps: 0 };
    const now = 1800000500n;
    const record = {
        ...vectorRecord, rules, positions: [], realized: 0n, dayPnl: 0n, hwm: 1000000000n, dayStartEquity: 1000000000n,
        pausedUntil: 0n, day: (now - 10800n) / 86400n, pending: noPending,
    };
    // Half the bank, nothing lost: no drawdown, and buys go on.
    const half = tradingView(record, { ...rules, bankUsd: 500000000n }, now, new Map(), 6, 0n);
    assert.equal(half.equity, 500000000n);
    assert.equal(half.hwm, 500000000n);
    assert.equal(half.drawdownFloor, 425000000n);
    assert.equal(half.ddStopped, false);
    assert.deepEqual(checkTrade(half, { kind: "buy", token: 0x05edn, usd: 1000000n }, now), {});
    // $50 lost, then a $200 bank: the loss is 25% of it, past the 15% stop.
    const small = tradingView({ ...record, realized: -50000000n, hwm: 1000000000n }, { ...rules, bankUsd: 200000000n }, now, new Map(), 6, 0n);
    assert.equal(small.hwm, 200000000n);
    assert.equal(small.equity, 150000000n);
    assert.equal(small.ddStopped, true);
});
test("the agent knows before proving which buys need its owner", () => {
    const rules = { ...vectorRules, stopBps: 0, breakevenBps: 0, trailBps: 0, timeStopSecs: 0n, flatSecs: 0n, maxHoldSecs: 0n, drainBps: 0 };
    const now = 1800000500n;
    const record = { ...vectorRecord, rules, pausedUntil: 0n, positions: vectorRecord.positions.map((p) => ({ ...p, stopX128: 0n })), day: (now - 10800n) / 86400n, pending: noPending };
    const view = tradingView(record, rules, now, new Map([[0x05edn, { markX128: x(2000000n) }]]), 6, 0n);
    const buy = (token, usd) => checkTrade(view, { kind: "buy", token, usd }, now);
    assert.deepEqual(buy(0x0dddn, 1n), { refuse: "TY_TOKEN_NOT_TRADABLE" });
    // 0x0b7c is cooling down until 1_800_001_800.
    assert.equal(buy(0x0b7cn, 1n).approvalFor?.reason, "TY_REENTRY_COOLDOWN");
    assert.deepEqual(buy(0x05edn, 10000000n), {});
    // Below its cost at the mark: no add.
    const losing = tradingView(record, rules, now, new Map([[0x05edn, { markX128: x(1000000n) }]]), 6, 0n);
    assert.deepEqual(checkTrade(losing, { kind: "buy", token: 0x05edn, usd: 1n }, now), { refuse: "TY_AVERAGING_DOWN" });
    assert.equal(buy(0x05edn, 60000000n).approvalFor?.reason, "TY_APPROVAL_REQUIRED");
    assert.deepEqual(checkTrade(view, { kind: "other", movesOut: true }, now), { refuse: "TY_TRADING_ONLY" });
    assert.deepEqual(checkTrade(view, { kind: "sell", token: 0x05edn }, now), {});
    const full = tradingView({ ...record, positions: [...record.positions, { ...record.positions[0], token: 0x0b7cn }, { ...record.positions[0], token: 0x0e0en }] }, rules, now, new Map(), 6, 0n);
    assert.deepEqual(checkTrade(full, { kind: "buy", token: 0x05ed0n, usd: 1n }, now), { refuse: "TY_TOKEN_NOT_TRADABLE" });
    assert.deepEqual(checkTrade({ ...full, rules: { ...rules, tokens: [...rules.tokens, 0x0f0fn] } }, { kind: "buy", token: 0x0f0fn, usd: 1n }, now), { refuse: "TY_MAX_POSITIONS" });
});
// ── The last trade at its real fill (trading.cairo, `settle_pending`; SECURITY_AUDIT.md, TY-43)
/** Rules with no stops, so a test sees only what the last trade's fill changes. */
const fillRules = {
    ...vectorRules, auto: false, stopBps: 0, breakevenBps: 0, trailBps: 0, timeStopSecs: 0n, flatSecs: 0n, maxHoldSecs: 0n,
    drainBps: 0, streakLosses: 3, streakPauseSecs: 1800n, reentrySecs: 1800n, reentrySameDay: false,
};
const fillNow = 1800000500n;
/** The book right after a trade: nothing lost yet today, no streak, no cooldown. */
const afterTrade = {
    ...vectorRecord, rules: fillRules, day: (fillNow - 10800n) / 86400n, dayPnl: 0n, dayStartEquity: 1000000000n,
    realized: 0n, hwm: 1000000000n, streak: 0, pausedUntil: 0n, lastAt: 1800000000n, cooldowns: [],
};
test("the agent sees its last buy at what it really brought, as the next proof books it", () => {
    // $100 for at least 49 units at $2 ($98, 2% under): booked at 49 until the next transaction;
    // the market paid 51 ($102).
    const bought = {
        ...afterTrade,
        pending: { kind: PENDING_BUY, token: 0x05edn, amount: 49n, tracked: 0n, booked: 0n, cost: 0n },
        positions: [{ ...vectorRecord.positions[0], qty: 49n, cost: 100000000n, stopX128: 0n }],
    };
    const marks = new Map([[0x05edn, { markX128: x(2000000n) }]]);
    const settled = settlePending(bought, fillRules, 51n, 6);
    assert.equal(settled.positions[0].qty, 51n);
    assert.equal(settled.pending.kind, PENDING_NONE);
    const view = tradingView(bought, fillRules, fillNow, marks, 6, 51n);
    assert.equal(view.positions[0].qty, 51n);
    assert.equal(view.positions[0].valueUsd, 102000000n);
    assert.equal(view.positions[0].openPnl, 2000000n);
    // So a second buy is an add to a winning position: the owner's approval, not "averaging down".
    // At its minimum the position looked $2 down, and every add was refused (TY-43).
    assert.equal(checkTrade(view, { kind: "buy", token: 0x05edn, usd: 10000000n }, fillNow).approvalFor?.reason, "TY_APPROVAL_REQUIRED");
    const atMinimum = tradingView(bought, fillRules, fillNow, marks, 6, 49n);
    assert.deepEqual(checkTrade(atMinimum, { kind: "buy", token: 0x05edn, usd: 10000000n }, fillNow), { refuse: "TY_AVERAGING_DOWN" });
    // A fill under the minimum (the adapter's floor refuses one) adds nothing.
    assert.equal(settlePending(bought, fillRules, 48n, 6).positions[0].qty, 49n);
});
test("the agent sees its last sale's real result, and the cooldown and pause a loss starts", () => {
    // test_trading_flow.cairo: 50 units sold for at least $97 (booked: -$3), the market paid $99.
    const sold = {
        ...afterTrade,
        realized: -3000000n,
        dayPnl: -3000000n,
        positions: [],
        pending: { kind: PENDING_SELL, token: 0x05edn, amount: 50n, tracked: 50n, booked: 97000000n, cost: 100000000n },
    };
    const losing = settlePending(sold, fillRules, 99000000n, 6);
    assert.equal(losing.realized, -1000000n);
    assert.equal(losing.dayPnl, -1000000n);
    assert.equal(losing.streak, 1);
    assert.deepEqual(losing.cooldowns, [{ token: 0x05edn, until: 1800001800n }]);
    assert.equal(losing.pending.kind, PENDING_NONE);
    // Buying it back now takes the owner's approval (re-entry), which the agent asks for before
    // proving; before the fill was booked, it saw no cooldown and went on to prove a refused buy.
    const view = tradingView(sold, { ...fillRules, auto: true, autoMaxUsd: 50000000n }, fillNow, new Map(), 6, 99000000n);
    assert.equal(checkTrade(view, { kind: "buy", token: 0x05edn, usd: 10000000n }, fillNow).approvalFor?.reason, "TY_REENTRY_COOLDOWN");
    // The third losing sale in a row pauses buys for 30 minutes, and the streak starts over.
    const third = settlePending({ ...sold, streak: 2 }, fillRules, 99000000n, 6);
    assert.equal(third.streak, 0);
    assert.equal(third.pausedUntil, 1800001800n);
    const paused = tradingView({ ...sold, streak: 2 }, { ...fillRules, auto: true, autoMaxUsd: 50000000n }, fillNow, new Map(), 6, 99000000n);
    assert.equal(paused.buysNeedApproval, "pause");
    assert.equal(checkTrade(paused, { kind: "buy", token: 0x0b7cn, usd: 10000000n }, fillNow).approvalFor?.reason, "TY_LOSS_STREAK_PAUSE");
    // Not the same day again: the cooldown lasts until the owner's next day starts.
    const sameDay = settlePending(sold, { ...fillRules, reentrySameDay: true }, 99000000n, 6);
    assert.equal(sameDay.cooldowns[0].until, ((1800000000n - 10800n) / 86400n + 1n) * 86400n + 10800n);
    // A sale that brought its cost back or more: no loss, the streak ends, no cooldown.
    const won = settlePending({ ...sold, streak: 2 }, fillRules, 101000000n, 6);
    assert.equal(won.realized, 1000000n);
    assert.equal(won.streak, 0);
    assert.deepEqual(won.cooldowns, []);
    // Only the tracked part of a sale is booked (its share of the fill), in USDC's own decimals.
    const part = settlePending({ ...sold, pending: { ...sold.pending, amount: 100n, booked: 48500000n, cost: 50000000n } }, fillRules, 99n * 10n ** 18n, 18);
    assert.equal(part.realized, -3000000n + 1000000n);
    // A sale of a token with no position is not booked.
    assert.deepEqual(settlePending({ ...sold, pending: { ...sold.pending, tracked: 0n } }, fillRules, 99000000n, 6), { ...sold, pending: noPending });
});
test("past eight cooldowns, the soonest to end becomes a pause, as the derive keeps it", () => {
    const cooldowns = Array.from({ length: 8 }, (_, i) => ({ token: BigInt(0x100 + i), until: 1800000900n + BigInt(i) }));
    const sold = {
        ...afterTrade,
        positions: [],
        cooldowns,
        pending: { kind: PENDING_SELL, token: 0x05edn, amount: 50n, tracked: 50n, booked: 97000000n, cost: 100000000n },
    };
    const settled = settlePending(sold, fillRules, 99000000n, 6);
    assert.equal(settled.cooldowns.length, 8);
    assert.equal(settled.pausedUntil, 1800000900n);
    assert.ok(!settled.cooldowns.some((c) => c.token === 0x100n));
    assert.deepEqual(settled.cooldowns.at(-1), { token: 0x05edn, until: 1800001800n });
    // A cooldown already running for the token keeps the later end.
    const again = settlePending({ ...sold, cooldowns: [{ token: 0x05edn, until: 1800009000n }] }, fillRules, 99000000n, 6);
    assert.deepEqual(again.cooldowns, [{ token: 0x05edn, until: 1800009000n }]);
});
// ── Approvals: used and expired ones never block later ones (registry.cairo, `find_approval`)
import { readApprovals } from "../typhoon-agentic-wallet/scripts/approvals.js";
import { parseTradeApprovalHash, tradeApprovalLink } from "../typhoon-agentic-wallet/scripts/trading.js";
test("approvals the agent never used don't block the next one once expired", async () => {
    const stored = new Map();
    const reader = {
        getApprovalFloor: async () => 0n,
        getPurchaseApproval: async (slot) => stored.get(order.indexOf(slot)),
    };
    const { approvalSlot } = await import("../typhoon-agentic-wallet/scripts/approvals.js");
    const order = Array.from({ length: 70 }, (_, n) => approvalSlot(7n, 9n, BigInt(n)));
    const at = (n, expiresAt) => stored.set(n, { maxUsdc: 1n, expiresAt, intentHash: 0n, signatureR: 1n, signatureS: 1n, used: false });
    for (let n = 0; n < 10; n++)
        at(n, 99n);
    assert.equal((await readApprovals(reader, 7n, 9n, 100n)).free, 10n);
    // Eight live ones fill the scan: no room for another until they are used or expire.
    for (let n = 10; n < 18; n++)
        at(n, 1000n);
    assert.equal((await readApprovals(reader, 7n, 9n, 100n)).free, undefined);
    assert.equal((await readApprovals(reader, 7n, 9n, 1001n)).free, 18n);
});
test("a buy approval link carries the vault, the token and the amount", () => {
    const link = tradeApprovalLink("https://app.example/#/x", { vault: 0x7a17n, token: 0x0b7cn, maxUsdc: 25000000n, reason: "TY_DAILY_LOSS_CAP" });
    assert.match(link, /^https:\/\/app\.example\/#\/approve\?t=/);
    assert.deepEqual(parseTradeApprovalHash(link.slice(link.indexOf("#"))), { vault: 0x7a17n, token: 0x0b7cn, maxUsdc: 25000000n, reason: "TY_DAILY_LOSS_CAP" });
    assert.equal(parseTradeApprovalHash("#/approve?r=abc"), undefined);
    const bad = Buffer.from(JSON.stringify({ v: "0x1", t: "0x0", m: "5" })).toString("base64url");
    assert.throws(() => parseTradeApprovalHash(`#/approve?t=${bad}`), /damaged/);
});
test("the agent reads its trading record from its slot", () => {
    assert.throws(() => decryptAgentRecord(1n, 0n, { encState: [], salt: 0n }), /TY_STATE_MALFORMED/);
});
