// The trading guardrails (guardrails version 7) and the agent's trading record: the same layout
// and the same arithmetic as contracts/src/trading.cairo, which enforces them inside the proof of
// every agent transaction. Here they are encoded for the owner's browser to encrypt, decoded for
// the agent to know its limits, and summed up for the owner's Trading screen. Nothing computed here
// lets anything through: only the derive decides.
//
//   Rules: RULES_FIXED_LEN + n_tokens felts, after a version 6 policy's services.
//   Record: after the spend state's STATE_LEN felts, while trading rules are in force.
import { shortString } from "starknet";
import { poseidon } from "./crypto.js";
import { STATE_LEN } from "./constants.js";
import { TyphoonError, decodeSpendState } from "./guardrails.js";
const ss = (s) => BigInt(shortString.encodeShortString(s));
export const MAX_TRADING_TOKENS = 12;
export const MAX_POSITIONS = 8;
export const MAX_COOLDOWNS = 8;
/** The widest slippage an owner may allow: 10%. */
export const MAX_SLIPPAGE_BPS = 1_000;
/** The longest cool-off: 30 days. */
export const MAX_COOL_OFF = 2592000n;
/** The longest other duration: 10 years. */
export const MAX_DURATION = 315360000n;
export const BPS = 10_000;
export const HOUR = 3600n;
export const DAY = 86400n;
/** The mark's averaging period (2 minutes), the hours of history kept, the trade deadline. */
export const MARK_PERIOD = 120n;
export const HISTORY_HOURS = 24n;
export const TRADE_DEADLINE = 300n;
/** The oldest market a trading transaction accepts: 5 minutes. */
export const MAX_MARKET_AGE = 300n;
export const FLAG_BLOCK_LIST = 1n;
export const FLAG_NO_WITHDRAWALS = 2n;
export const FLAG_AUTO = 4n;
export const FLAG_WINS_GROW = 8n;
export const FLAG_NO_ADDS = 16n;
export const FLAG_REENTRY_SAME_DAY = 32n;
const ALL_FLAGS = 63n;
export const RULES_FIXED_LEN = 32;
export const RULES_MAX_LEN = RULES_FIXED_LEN + MAX_TRADING_TOKENS; // 44
export const TRADING_RECORD_VERSION = 1n;
export const RECORD_HEADER_LEN = 16;
export const POSITION_LEN = 8;
export const COOLDOWN_LEN = 2;
export const RECORD_MAX_LEN = RECORD_HEADER_LEN + RULES_MAX_LEN + 1 + POSITION_LEN * MAX_POSITIONS + 1 + COOLDOWN_LEN * MAX_COOLDOWNS; // 142
export const PENDING_NONE = 0;
export const PENDING_BUY = 1;
export const PENDING_SELL = 2;
/** The service wallet trade approvals are filed under (`approval_slot`). */
export const TRADE_APPROVAL_WALLET = ss("TYPHOON_TRADE_APPROVAL:V1");
/** Tag of what a trade approval approves: buying one token. */
export const TRADE_INTENT_TAG = ss("TYPHOON_TRADE_INTENT:V1");
const U32_MAX = 2n ** 32n - 1n;
const U64_MAX = 2n ** 64n - 1n;
const U128_MAX = 2n ** 128n - 1n;
const ADDRESS_BOUND = 2n ** 251n;
const FELT_PRIME = 2n ** 251n + 17n * 2n ** 192n + 1n;
const ONE_X128 = 1n << 128n;
function malformed(detail) {
    return new TyphoonError("TY_GUARDRAILS_MALFORMED", detail);
}
function check(condition, detail) {
    if (!condition)
        throw malformed(detail);
}
/** The rules the owner may save (`assert_rules_well_formed`). */
export function assertTradingRulesWellFormed(r) {
    const u32 = (x) => Number.isInteger(x) && x >= 0 && BigInt(x) <= U32_MAX;
    const u64 = (x) => x >= 0n && x <= U64_MAX;
    const u128 = (x) => x >= 0n && x <= U128_MAX;
    for (const [name, v] of [
        ["sizeBps", r.sizeBps], ["riskBps", r.riskBps], ["exposureBps", r.exposureBps], ["maxPositions", r.maxPositions],
        ["slippageBps", r.slippageBps], ["dayLossBps", r.dayLossBps], ["dayStartSecs", r.dayStartSecs],
        ["streakLosses", r.streakLosses], ["drawdownBps", r.drawdownBps], ["lateBps", r.lateBps], ["stopBps", r.stopBps],
        ["stopRangeTenths", r.stopRangeTenths], ["breakevenBps", r.breakevenBps], ["trailStartBps", r.trailStartBps],
        ["trailBps", r.trailBps], ["timeStopGainBps", r.timeStopGainBps], ["flatBandBps", r.flatBandBps], ["drainBps", r.drainBps],
    ])
        check(u32(v), name);
    for (const [name, v] of [
        ["coolOffSecs", r.coolOffSecs], ["streakPauseSecs", r.streakPauseSecs], ["reentrySecs", r.reentrySecs],
        ["restart", r.restart], ["timeStopSecs", r.timeStopSecs], ["flatSecs", r.flatSecs], ["maxHoldSecs", r.maxHoldSecs],
    ])
        check(u64(v), name);
    for (const [name, v] of [
        ["autoMaxUsd", r.autoMaxUsd], ["sizeUsd", r.sizeUsd], ["bankUsd", r.bankUsd], ["dayLossUsd", r.dayLossUsd],
        ["minLiquidityUsd", r.minLiquidityUsd],
    ])
        check(u128(v), name);
    check(r.bankUsd !== 0n, "a trading bank is needed");
    check(r.maxPositions >= 1 && r.maxPositions <= MAX_POSITIONS, "1 to 8 positions");
    check(r.slippageBps >= 1 && r.slippageBps <= MAX_SLIPPAGE_BPS, "slippage between 0.01% and 10%");
    check(r.coolOffSecs <= MAX_COOL_OFF, "a cool-off of 30 days at most");
    check(BigInt(r.dayStartSecs) < DAY, "the day starts within 24 hours of midnight");
    check(r.sizeBps <= BPS && r.riskBps <= BPS && r.exposureBps <= BPS, "a share over 100%");
    check(r.dayLossBps <= BPS && r.drawdownBps < BPS, "a loss share over 100%");
    check(r.stopBps < BPS && r.trailBps < BPS && r.drainBps < BPS, "a stop at 100%");
    check(r.stopRangeTenths <= 1_000, "stopRangeTenths");
    check(r.riskBps === 0 || r.stopBps !== 0 || r.stopRangeTenths !== 0, "risk sizing needs a stop at the buy");
    check(r.streakLosses === 0 || r.streakPauseSecs !== 0n, "a loss streak needs its pause");
    check(r.flatSecs === 0n || r.flatBandBps !== 0, "a flat stop needs its band");
    check(r.trailBps !== 0 || r.trailStartBps === 0, "a trailing start needs the trail");
    check(r.timeStopSecs !== 0n || r.timeStopGainBps === 0, "a time stop's gain needs its time");
    check(r.flatSecs !== 0n || r.flatBandBps === 0, "a flat band needs its time");
    check(r.streakPauseSecs <= MAX_DURATION && r.reentrySecs <= MAX_DURATION, "durations of 10 years at most");
    check(r.timeStopSecs <= MAX_DURATION && r.flatSecs <= MAX_DURATION && r.maxHoldSecs <= MAX_DURATION, "durations of 10 years at most");
    check(r.tokens.length <= MAX_TRADING_TOKENS, `at most ${MAX_TRADING_TOKENS} tokens`);
    const seen = new Set();
    for (const t of r.tokens) {
        check(t > 0n && t < ADDRESS_BOUND, "token");
        check(!seen.has(t), "a token listed twice");
        seen.add(t);
    }
}
const flag = (on, bit) => (on ? bit : 0n);
/** `encode_rules`: RULES_FIXED_LEN + tokens.length felts. */
export function encodeTradingRules(r) {
    assertTradingRulesWellFormed(r);
    const flags = flag(r.blockList, FLAG_BLOCK_LIST) +
        flag(r.noWithdrawals, FLAG_NO_WITHDRAWALS) +
        flag(r.auto, FLAG_AUTO) +
        flag(r.winsGrow, FLAG_WINS_GROW) +
        flag(r.noAdds, FLAG_NO_ADDS) +
        flag(r.reentrySameDay, FLAG_REENTRY_SAME_DAY);
    const n = (x) => BigInt(x);
    return [
        flags, r.coolOffSecs, r.autoMaxUsd, r.sizeUsd, n(r.sizeBps), n(r.riskBps), r.bankUsd, n(r.exposureBps),
        n(r.maxPositions), n(r.slippageBps), r.dayLossUsd, n(r.dayLossBps), n(r.dayStartSecs), n(r.streakLosses),
        r.streakPauseSecs, r.reentrySecs, n(r.drawdownBps), r.restart, n(r.lateBps), r.minLiquidityUsd, n(r.stopBps),
        n(r.stopRangeTenths), n(r.breakevenBps), n(r.trailStartBps), n(r.trailBps), r.timeStopSecs, n(r.timeStopGainBps),
        r.flatSecs, n(r.flatBandBps), r.maxHoldSecs, n(r.drainBps), n(r.tokens.length), ...r.tokens,
    ];
}
/** `decode_rules`: the rules at the start of `felts`, and how many felts they took. */
export function decodeTradingRules(felts) {
    check(felts.length >= RULES_FIXED_LEN, "trading rules too short");
    const u32 = (i) => {
        check(felts[i] <= U32_MAX, `rule ${i}`);
        return Number(felts[i]);
    };
    const u64 = (i) => {
        check(felts[i] <= U64_MAX, `rule ${i}`);
        return felts[i];
    };
    const u128 = (i) => {
        check(felts[i] <= U128_MAX, `rule ${i}`);
        return felts[i];
    };
    const flags = felts[0];
    check(flags <= ALL_FLAGS, "flags");
    const nTokens = u32(31);
    check(nTokens <= MAX_TRADING_TOKENS, "n_tokens");
    check(felts.length >= RULES_FIXED_LEN + nTokens, "tokens");
    const tokens = felts.slice(RULES_FIXED_LEN, RULES_FIXED_LEN + nTokens);
    const rules = {
        blockList: (flags & FLAG_BLOCK_LIST) !== 0n,
        tokens,
        noWithdrawals: (flags & FLAG_NO_WITHDRAWALS) !== 0n,
        auto: (flags & FLAG_AUTO) !== 0n,
        autoMaxUsd: u128(2),
        coolOffSecs: u64(1),
        sizeUsd: u128(3),
        sizeBps: u32(4),
        riskBps: u32(5),
        winsGrow: (flags & FLAG_WINS_GROW) !== 0n,
        bankUsd: u128(6),
        exposureBps: u32(7),
        maxPositions: u32(8),
        noAdds: (flags & FLAG_NO_ADDS) !== 0n,
        slippageBps: u32(9),
        dayLossUsd: u128(10),
        dayLossBps: u32(11),
        dayStartSecs: u32(12),
        streakLosses: u32(13),
        streakPauseSecs: u64(14),
        reentrySecs: u64(15),
        reentrySameDay: (flags & FLAG_REENTRY_SAME_DAY) !== 0n,
        drawdownBps: u32(16),
        restart: u64(17),
        lateBps: u32(18),
        minLiquidityUsd: u128(19),
        stopBps: u32(20),
        stopRangeTenths: u32(21),
        breakevenBps: u32(22),
        trailStartBps: u32(23),
        trailBps: u32(24),
        timeStopSecs: u64(25),
        timeStopGainBps: u32(26),
        flatSecs: u64(27),
        flatBandBps: u32(28),
        maxHoldSecs: u64(29),
        drainBps: u32(30),
    };
    assertTradingRulesWellFormed(rules);
    return { rules, used: RULES_FIXED_LEN + nTokens };
}
/** Signed i128 as a felt, and back. */
const feltOfSigned = (x) => (x < 0n ? FELT_PRIME + x : x);
function signedOfFelt(x) {
    const v = x > FELT_PRIME / 2n ? x - FELT_PRIME : x;
    if (v > 2n ** 127n - 1n || v < -(2n ** 127n))
        throw new TyphoonError("TY_STATE_MALFORMED", "i128");
    return v;
}
/** `encode_record`: the trading record's felts (after the spend state). */
export function encodeTradingRecord(r) {
    const out = [
        TRADING_RECORD_VERSION, r.day, feltOfSigned(r.dayPnl), feltOfSigned(r.dayStartEquity), feltOfSigned(r.realized),
        feltOfSigned(r.hwm), BigInt(r.streak), r.pausedUntil, r.ddStopped ? 1n : 0n, r.lastAt,
        BigInt(r.pending.kind), r.pending.token, r.pending.amount, r.pending.tracked, r.pending.booked, r.pending.cost,
        ...encodeTradingRules(r.rules), BigInt(r.positions.length),
    ];
    for (const p of r.positions)
        out.push(p.token, p.qty, p.cost, p.openedAt, p.entryX128, p.stopX128, p.peakX128, p.depthUsd);
    out.push(BigInt(r.cooldowns.length));
    for (const c of r.cooldowns)
        out.push(c.token, c.until);
    return out;
}
/** `decode_record`. */
export function decodeTradingRecord(felts) {
    const bad = (detail) => new TyphoonError("TY_STATE_MALFORMED", detail);
    if (felts.length < RECORD_HEADER_LEN + RULES_FIXED_LEN + 2)
        throw bad("trading record too short");
    if (felts[0] !== TRADING_RECORD_VERSION)
        throw bad("trading record version");
    if (felts[8] > 1n || felts[10] > BigInt(PENDING_SELL))
        throw bad("trading record header");
    let decoded;
    try {
        decoded = decodeTradingRules(felts.slice(RECORD_HEADER_LEN));
    }
    catch {
        throw bad("rules in force");
    }
    let at = RECORD_HEADER_LEN + decoded.used;
    const nPositions = Number(felts[at] ?? -1n);
    if (!(nPositions >= 0 && nPositions <= MAX_POSITIONS))
        throw bad("positions");
    at += 1;
    const positions = [];
    for (let i = 0; i < nPositions; i++) {
        const b = at + POSITION_LEN * i;
        if (felts.length <= b + 7)
            throw bad("positions");
        const [token, qty, cost, openedAt, entryX128, stopX128, peakX128, depthUsd] = felts.slice(b, b + 8);
        positions.push({ token, qty, cost, openedAt, entryX128, stopX128, peakX128, depthUsd });
    }
    at += POSITION_LEN * nPositions;
    const nCooldowns = Number(felts[at] ?? -1n);
    if (!(nCooldowns >= 0 && nCooldowns <= MAX_COOLDOWNS))
        throw bad("cooldowns");
    at += 1;
    if (felts.length !== at + COOLDOWN_LEN * nCooldowns)
        throw bad("trading record length");
    const cooldowns = [];
    for (let j = 0; j < nCooldowns; j++)
        cooldowns.push({ token: felts[at + 2 * j], until: felts[at + 2 * j + 1] });
    return {
        rules: decoded.rules,
        day: felts[1],
        dayPnl: signedOfFelt(felts[2]),
        dayStartEquity: signedOfFelt(felts[3]),
        realized: signedOfFelt(felts[4]),
        hwm: signedOfFelt(felts[5]),
        streak: Number(felts[6]),
        pausedUntil: felts[7],
        ddStopped: felts[8] === 1n,
        lastAt: felts[9],
        pending: {
            kind: Number(felts[10]),
            token: felts[11],
            amount: felts[12],
            tracked: felts[13],
            booked: felts[14],
            cost: felts[15],
        },
        positions,
        cooldowns,
    };
}
/**
 * The agent's record as the derive writes it (`decode_agent_record`): the spend state, then the
 * trading record while trading rules are in force.
 */
export function decodeAgentRecord(felts) {
    const state = decodeSpendState(felts.slice(0, STATE_LEN));
    if (felts.length <= STATE_LEN)
        return { state };
    return { state, trading: decodeTradingRecord(felts.slice(STATE_LEN)) };
}
/** The hash a trade approval approves: buying `token` (`trade_intent_hash`). */
export function tradeIntentHash(token) {
    return poseidon([TRADE_INTENT_TAG, token]);
}
const TRADE_REASONS = ["TY_APPROVAL_REQUIRED", "TY_DAILY_LOSS_CAP", "TY_LOSS_STREAK_PAUSE", "TY_REENTRY_COOLDOWN"];
const toB64url = (text) => {
    let bin = "";
    for (const b of new TextEncoder().encode(text))
        bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (s) => {
    const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};
const hexOf = (x) => `0x${x.toString(16)}`;
/** The link the agent sends for a buy the trading rules hold back. */
export function tradeApprovalLink(appUrl, r) {
    const body = { v: hexOf(r.vault), t: hexOf(r.token), m: r.maxUsdc.toString(), ...(r.reason ? { why: r.reason } : {}) };
    return `${appUrl.replace(/#.*$/, "").replace(/\/+$/, "")}/#/approve?t=${toB64url(JSON.stringify(body))}`;
}
/** The buy in an approval link's hash (`#/approve?t=…`), checked; undefined when there is none. */
export function parseTradeApprovalHash(hash) {
    const i = hash.indexOf("?");
    const t = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : "").get("t");
    if (!t)
        return undefined;
    const raw = JSON.parse(fromB64url(t));
    const str = (x) => (typeof x === "string" ? x : undefined);
    const vault = str(raw.v);
    const token = str(raw.t);
    const max = str(raw.m);
    const addr = /^0x[0-9a-fA-F]{1,63}$/;
    if (!vault || !addr.test(vault) || !token || !addr.test(token) || !max || !/^[0-9]{1,38}$/.test(max))
        throw new Error("this approval link is damaged");
    if (BigInt(token) === 0n || BigInt(max) === 0n || BigInt(token) >= ADDRESS_BOUND)
        throw new Error("this approval link is damaged");
    const reason = str(raw.why);
    return { vault: BigInt(vault), token: BigInt(token), maxUsdc: BigInt(max), ...(reason && TRADE_REASONS.includes(reason) ? { reason } : {}) };
}
// ── The cool-off (4)
const minNonZero = (a, b) => (a === 0 || a === 0n ? b : b === 0 || b === 0n || a < b ? a : b);
const min = (a, b) => (a < b ? a : b);
const max = (a, b) => (a > b ? a : b);
function tighterTokens(a, b) {
    if (!a.blockList && !b.blockList)
        return { blockList: false, tokens: a.tokens.filter((t) => b.tokens.includes(t)) };
    if (a.blockList && b.blockList) {
        const union = [...a.tokens, ...b.tokens.filter((t) => !a.tokens.includes(t))];
        return union.length > MAX_TRADING_TOKENS ? { blockList: false, tokens: [] } : { blockList: true, tokens: union };
    }
    if (!a.blockList)
        return { blockList: false, tokens: a.tokens.filter((t) => !b.tokens.includes(t)) };
    return { blockList: false, tokens: b.tokens.filter((t) => !a.tokens.includes(t)) };
}
function pair(a, b, pick) {
    if (a[0] === 0 || a[0] === 0n)
        return b;
    if (b[0] === 0 || b[0] === 0n)
        return a;
    return pick(a, b);
}
/** Every rule of `a` and `b` at its tighter setting (`tighter`). */
export function tighterRules(a, b) {
    const [trailBps, trailStartBps] = pair([a.trailBps, a.trailStartBps], [b.trailBps, b.trailStartBps], (x, y) => [min(x[0], y[0]), min(x[1], y[1])]);
    const [timeStopSecs, timeStopGainBps] = pair([a.timeStopSecs, a.timeStopGainBps], [b.timeStopSecs, b.timeStopGainBps], (x, y) => [min(x[0], y[0]), max(x[1], y[1])]);
    const [flatSecs, flatBandBps] = pair([a.flatSecs, a.flatBandBps], [b.flatSecs, b.flatBandBps], (x, y) => [min(x[0], y[0]), max(x[1], y[1])]);
    const [streakLosses, streakPauseSecs] = pair([a.streakLosses, a.streakPauseSecs], [b.streakLosses, b.streakPauseSecs], (x, y) => [min(x[0], y[0]), max(x[1], y[1])]);
    return {
        ...tighterTokens(a, b),
        noWithdrawals: a.noWithdrawals || b.noWithdrawals,
        auto: a.auto && b.auto,
        autoMaxUsd: min(a.autoMaxUsd, b.autoMaxUsd),
        coolOffSecs: max(a.coolOffSecs, b.coolOffSecs),
        sizeUsd: minNonZero(a.sizeUsd, b.sizeUsd),
        sizeBps: minNonZero(a.sizeBps, b.sizeBps),
        riskBps: minNonZero(a.riskBps, b.riskBps),
        winsGrow: a.winsGrow && b.winsGrow,
        bankUsd: min(a.bankUsd, b.bankUsd),
        exposureBps: minNonZero(a.exposureBps, b.exposureBps),
        maxPositions: min(a.maxPositions, b.maxPositions),
        noAdds: a.noAdds || b.noAdds,
        slippageBps: min(a.slippageBps, b.slippageBps),
        dayLossUsd: minNonZero(a.dayLossUsd, b.dayLossUsd),
        dayLossBps: minNonZero(a.dayLossBps, b.dayLossBps),
        dayStartSecs: a.dayStartSecs,
        streakLosses,
        streakPauseSecs,
        reentrySecs: max(a.reentrySecs, b.reentrySecs),
        reentrySameDay: a.reentrySameDay || b.reentrySameDay,
        drawdownBps: minNonZero(a.drawdownBps, b.drawdownBps),
        restart: a.restart,
        lateBps: minNonZero(a.lateBps, b.lateBps),
        minLiquidityUsd: max(a.minLiquidityUsd, b.minLiquidityUsd),
        stopBps: minNonZero(a.stopBps, b.stopBps),
        stopRangeTenths: minNonZero(a.stopRangeTenths, b.stopRangeTenths),
        breakevenBps: minNonZero(a.breakevenBps, b.breakevenBps),
        trailStartBps,
        trailBps,
        timeStopSecs,
        timeStopGainBps,
        flatSecs,
        flatBandBps,
        maxHoldSecs: minNonZero(a.maxHoldSecs, b.maxHoldSecs),
        drainBps: minNonZero(a.drainBps, b.drainBps),
    };
}
/** The rules in force at `now` (`effective_rules`): a looser save applies once the cool-off has passed. */
export function effectiveRules(inForce, latest, savedAt, now) {
    if (!inForce)
        return latest;
    if (now >= savedAt + inForce.coolOffSecs)
        return latest;
    return latest ? tighterRules(inForce, latest) : inForce;
}
/** When the saved rules apply in full (undefined: already). */
export function fullyAppliesAt(inForce, savedAt, now) {
    if (!inForce)
        return undefined;
    const at = savedAt + inForce.coolOffSecs;
    return now >= at ? undefined : at;
}
// ── Where the agent stands (for the owner's Trading screen)
/** The owner's day `now` falls in, and when the next one starts. */
export const ownerDay = (now, dayStartSecs) => (now - BigInt(dayStartSecs)) / DAY;
export const nextDayStart = (t, dayStartSecs) => (ownerDay(t, dayStartSecs) + 1n) * DAY + BigInt(dayStartSecs);
/** The USD value (6 decimals) of `amount` base units at `priceX128` (USDC base units per base unit), rounded down. */
export function usdDown(amount, priceX128, usdcDecimals) {
    const units = (priceX128 * amount) / ONE_X128;
    return usdcDecimals >= 6 ? units / 10n ** BigInt(usdcDecimals - 6) : units * 10n ** BigInt(6 - usdcDecimals);
}
function stopHitOf(r, p, mark, market, now) {
    const held = now - p.openedAt;
    const b = BigInt(BPS);
    if (p.stopX128 !== 0n && mark <= p.stopX128)
        return "stop";
    if (r.timeStopSecs !== 0n && held >= r.timeStopSecs && mark * b < p.entryX128 * (b + BigInt(r.timeStopGainBps)))
        return "time";
    if (r.flatSecs !== 0n && held >= r.flatSecs) {
        const moved = mark >= p.entryX128 ? mark - p.entryX128 : p.entryX128 - mark;
        if (moved * b < p.entryX128 * BigInt(r.flatBandBps))
            return "flat";
    }
    if (r.maxHoldSecs !== 0n && held >= r.maxHoldSecs)
        return "max-hold";
    if (r.drainBps !== 0 && market?.hasDepth && p.depthUsd !== 0n && market.depthUsd !== undefined) {
        if (market.depthUsd <= (p.depthUsd * BigInt(BPS - r.drainBps)) / b)
            return "drain";
    }
    return undefined;
}
/** A cooldown for `token` until `until` (the later one stands); past `MAX_COOLDOWNS`, the soonest ends as a pause (`add_cooldown`). */
function addCooldown(cooldowns, pausedUntil, token, until) {
    let found = false;
    let out = cooldowns.map((c) => {
        if (c.token !== token)
            return c;
        found = true;
        return { token, until: max(c.until, until) };
    });
    if (!found)
        out = [...out, { token, until }];
    if (out.length > MAX_COOLDOWNS) {
        let first = 0;
        for (let i = 1; i < out.length; i++)
            if (out[i].until < out[first].until)
                first = i;
        pausedUntil = max(pausedUntil, out[first].until);
        out = out.filter((_, k) => k !== first);
    }
    return { cooldowns: out, pausedUntil };
}
/**
 * The record's last trade booked at its real fill, as the next transaction's derive does before
 * anything else (`settle_pending`). A buy, booked at its minimum, gets what the fill brought above
 * it. A sale, booked at its worst, gets its result corrected up to what it really brought; a losing
 * one counts in the streak (and its pause) and starts its token's re-entry cooldown. `fill` is the
 * registry's `get_trade_fill` for the record's slot, `rules` the rules in force.
 */
export function settlePending(record, rules, fill, usdcDecimals) {
    const pending = record.pending;
    const next = { ...record, pending: { kind: PENDING_NONE, token: 0n, amount: 0n, tracked: 0n, booked: 0n, cost: 0n } };
    if (pending.kind === PENDING_BUY) {
        const extra = fill > pending.amount ? fill - pending.amount : 0n;
        next.positions = record.positions.map((p) => (p.token === pending.token ? { ...p, qty: p.qty + extra } : p));
    }
    else if (pending.kind === PENDING_SELL && pending.tracked !== 0n) {
        const proceeds = (fill * pending.tracked) / pending.amount;
        const proceedsUsd = usdDown(proceeds, ONE_X128, usdcDecimals);
        if (proceedsUsd > pending.booked) {
            next.realized += proceedsUsd - pending.booked;
            next.dayPnl += proceedsUsd - pending.booked;
        }
        const soldAt = record.lastAt;
        if (proceedsUsd < pending.cost) {
            // A losing sale.
            next.streak += 1;
            if (rules.streakLosses !== 0 && next.streak >= rules.streakLosses) {
                next.pausedUntil = max(next.pausedUntil, soldAt + rules.streakPauseSecs);
                next.streak = 0;
            }
            let until = 0n;
            if (rules.reentrySecs !== 0n)
                until = soldAt + rules.reentrySecs;
            if (rules.reentrySameDay)
                until = max(until, nextDayStart(soldAt, rules.dayStartSecs));
            if (until !== 0n) {
                const added = addCooldown(next.cooldowns, next.pausedUntil, pending.token, until);
                next.cooldowns = added.cooldowns;
                next.pausedUntil = added.pausedUntil;
            }
        }
        else {
            next.streak = 0;
        }
    }
    return next;
}
/**
 * Where the agent stands at `now`: its last record, under the rules in force, at the marks known
 * (a position without a mark counts at its cost). What the next transaction will see, before its
 * own trade: the derive's checks stay the only ones that count. `fill` is the registry's
 * `get_trade_fill` for the record's slot (0 when the record has no pending trade): the record's
 * last trade is booked at it first, as the derive does.
 */
export function tradingView(record, rules, now, markets, usdcDecimals, fill) {
    // The last trade at its real fill (step 0 of `apply_trading`).
    if (record.pending.kind !== PENDING_NONE)
        record = settlePending(record, rules, fill, usdcDecimals);
    const bank = rules.bankUsd;
    // A bank the owner changed (step 1 of `apply_trading`): the equity's high and the day's start
    // move by the change, which is no gain or loss.
    const moved = bank - record.rules.bankUsd;
    if (moved !== 0n)
        record = { ...record, hwm: record.hwm + moved, dayStartEquity: record.dayStartEquity + moved };
    // The owner's restart (step 2 of `apply_trading`): positions written off at their marks, the
    // stops, the streak, the pause, the cooldowns and the day cleared.
    const restartPending = rules.restart > record.rules.restart;
    if (restartPending) {
        let writtenOff = 0n;
        for (const p of record.positions) {
            const market = markets.get(p.token);
            if (market)
                writtenOff += usdDown(p.qty, market.markX128, usdcDecimals) - p.cost;
        }
        const realized = record.realized + writtenOff;
        record = {
            ...record,
            realized,
            positions: [],
            cooldowns: [],
            streak: 0,
            pausedUntil: 0n,
            ddStopped: false,
            hwm: bank + realized,
            dayPnl: 0n,
            dayStartEquity: bank + realized,
        };
    }
    let openLoss = 0n;
    let locked = false;
    const positions = record.positions.map((p) => {
        const market = markets.get(p.token);
        if (!market)
            return { ...p };
        const valueUsd = usdDown(p.qty, market.markX128, usdcDecimals);
        if (valueUsd < p.cost)
            openLoss -= p.cost - valueUsd;
        // The stop as the next transaction tightens it from the peak.
        const peak = market.markX128 > p.peakX128 ? market.markX128 : p.peakX128;
        let stop = p.stopX128;
        const b = BigInt(BPS);
        if (rules.breakevenBps !== 0 && peak * b >= p.entryX128 * (b + BigInt(rules.breakevenBps)) && p.entryX128 > stop)
            stop = p.entryX128;
        if (rules.trailBps !== 0 && peak * b >= p.entryX128 * (b + BigInt(rules.trailStartBps))) {
            const trail = (peak * BigInt(BPS - rules.trailBps)) / b;
            if (trail > stop)
                stop = trail;
        }
        const tightened = { ...p, peakX128: peak, stopX128: stop };
        const stopHit = stopHitOf(rules, tightened, market.markX128, market, now);
        if (stopHit)
            locked = true;
        return { ...tightened, valueUsd, openPnl: valueUsd - p.cost, stopHit };
    });
    const equity = bank + record.realized + openLoss;
    const today = ownerDay(now, rules.dayStartSecs);
    const newDay = today !== record.day;
    const dayPnl = newDay ? 0n : record.dayPnl;
    const dayStartEquity = newDay ? equity : record.dayStartEquity;
    const hwm = equity > record.hwm ? equity : record.hwm;
    let dayCap;
    if (rules.dayLossUsd !== 0n)
        dayCap = rules.dayLossUsd;
    if (rules.dayLossBps !== 0) {
        const share = ((dayStartEquity > 0n ? dayStartEquity : 0n) * BigInt(rules.dayLossBps)) / BigInt(BPS);
        dayCap = dayCap === undefined ? share : min(dayCap, share);
    }
    const dayResult = dayPnl + openLoss;
    const dayCapLeft = dayCap === undefined ? undefined : max(0n, dayCap + dayResult);
    const drawdownFloor = rules.drawdownBps === 0 ? undefined : hwm <= 0n ? 0n : (hwm * BigInt(BPS - rules.drawdownBps)) / BigInt(BPS);
    const ddStopped = record.ddStopped || (drawdownFloor !== undefined && equity <= drawdownFloor);
    const cooldowns = record.cooldowns.filter((c) => c.until > now);
    const paused = now < record.pausedUntil;
    const buysNeedApproval = dayCapLeft !== undefined && dayCapLeft === 0n ? "daily-cap" : paused ? "pause" : !rules.auto ? "mode" : undefined;
    return {
        rules,
        restartPending,
        positions,
        equity,
        hwm,
        realized: record.realized,
        dayResult,
        dayCap,
        dayCapLeft,
        drawdownFloor,
        ddStopped,
        streak: record.streak,
        pausedUntil: paused ? record.pausedUntil : undefined,
        cooldowns,
        locked,
        buysNeedApproval,
        buysStopped: ddStopped || locked,
    };
}
/** The record a first trading transaction starts from (`fresh_record`). */
export function freshRecord(rules, now) {
    return {
        rules,
        day: ownerDay(now, rules.dayStartSecs),
        dayPnl: 0n,
        dayStartEquity: rules.bankUsd,
        realized: 0n,
        hwm: rules.bankUsd,
        streak: 0,
        pausedUntil: 0n,
        ddStopped: false,
        lastAt: 0n,
        pending: { kind: PENDING_NONE, token: 0n, amount: 0n, tracked: 0n, booked: 0n, cost: 0n },
        positions: [],
        cooldowns: [],
    };
}
/** Whether `token` is on the owner's list (allowed) or off it (when the list blocks). */
export function mayTrade(rules, token) {
    return rules.blockList ? !rules.tokens.includes(token) : rules.tokens.includes(token);
}
/**
 * What the derive will say about the agent's next transaction, from where it stands (`view`, at
 * fresh marks): the refusal it will raise, or, for a buy one of the soft limits stops, the owner's
 * approval it takes instead (`approvalFor`). Only the rules that need no new arithmetic are checked
 * here; sizes, exposure, floors, late and shallow markets are left to the proof, which decides.
 */
export function checkTrade(view, intent, now) {
    const r = view.rules;
    const hit = view.positions.filter((p) => p.stopHit).map((p) => p.token);
    if (intent.kind === "other") {
        if (intent.movesOut && r.noWithdrawals)
            return { refuse: "TY_TRADING_ONLY" };
        return hit.length ? { refuse: "TY_STOP_HIT" } : {};
    }
    if (intent.kind === "sell")
        return hit.length && !hit.includes(intent.token) ? { refuse: "TY_STOP_HIT" } : {};
    if (!mayTrade(r, intent.token))
        return { refuse: "TY_TOKEN_NOT_TRADABLE" };
    if (hit.length)
        return { refuse: "TY_STOP_HIT" };
    if (view.ddStopped)
        return { refuse: "TY_DRAWDOWN_STOP" };
    const held = view.positions.find((p) => p.token === intent.token);
    // Never into a position worth less than its cost at the mark; with no adds, never into one held.
    if (held && (r.noAdds || (held.valueUsd !== undefined && held.valueUsd < held.cost)))
        return { refuse: "TY_AVERAGING_DOWN" };
    if (!held && view.positions.length >= r.maxPositions)
        return { refuse: "TY_MAX_POSITIONS" };
    let reason;
    if (view.buysNeedApproval === "daily-cap")
        reason = "TY_DAILY_LOSS_CAP";
    else if (view.buysNeedApproval === "pause")
        reason = "TY_LOSS_STREAK_PAUSE";
    else if (view.cooldowns.some((c) => c.token === intent.token && c.until > now))
        reason = "TY_REENTRY_COOLDOWN";
    else if (!r.auto || intent.usd > r.autoMaxUsd)
        reason = "TY_APPROVAL_REQUIRED";
    return reason ? { approvalFor: { token: intent.token, valueUsd: intent.usd, reason } } : {};
}
/** Trading rules a new owner starts from: approval for every buy, H's and K's defaults. */
export function defaultTradingRules(bankUsd) {
    return {
        blockList: false,
        tokens: [],
        noWithdrawals: true,
        auto: false,
        autoMaxUsd: 0n,
        coolOffSecs: 12n * HOUR,
        sizeUsd: 0n,
        sizeBps: 200,
        riskBps: 0,
        winsGrow: false,
        bankUsd,
        exposureBps: 0,
        maxPositions: 3,
        noAdds: false,
        slippageBps: 300,
        dayLossUsd: 0n,
        dayLossBps: 800,
        dayStartSecs: 0,
        streakLosses: 3,
        streakPauseSecs: 30n * 60n,
        reentrySecs: 30n * 60n,
        reentrySameDay: false,
        drawdownBps: 1_500,
        restart: 0n,
        lateBps: 14_000,
        minLiquidityUsd: 0n,
        stopBps: 800,
        stopRangeTenths: 0,
        breakevenBps: 1_000,
        trailStartBps: 2_000,
        trailBps: 1_000,
        timeStopSecs: 0n,
        timeStopGainBps: 0,
        flatSecs: 0n,
        flatBandBps: 0,
        maxHoldSecs: 5n * DAY,
        drainBps: 0,
    };
}
