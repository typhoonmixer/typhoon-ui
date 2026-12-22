// What the agent may still do: its human's guardrails, decrypted with the vault's viewing key, and
// its latest spend record, run through the derive's own rules (`apply_spend` in
// contracts/src/guardrails.cairo). This only informs the agent: the guardrails derive enforces the
// guardrails inside the proof of every payment and contract interaction, whatever is computed here.
//
//   Guardrails, stored per vault as {R.x, salt, tag, c_0..c_{L−1}}, L = 34 + 2·recipients (≤ 234):
//     S     = k·R
//     p_i   = c_i − h('TYPHOON_GUARDRAILS_ENC:V1', S.x, salt, i)
//     check   tag == h('TYPHOON_GUARDRAILS_CMT:V1', S.x, salt, owner, L, p_0..p_{L−1})
//
//   Spend record n−1 (n = the next free slot; there is none before the first payment):
//     identity_key = h('IDENTITY_KEY_TAG:V1', vault, k, registry)
//     slot_id      = h('TYPHOON_STATE_SLOT:V1', identity_key, n−1, 0)
//     s_j          = e_j − h('TYPHOON_STATE_ENC:V1', identity_key, n−1, salt, j)
import { num } from "starknet";
import { BASE_CCTP_DOMAIN, EVM_ADDRESS_BOUND, MAX_TOKEN_RULES, U128_MAX } from "./constants.js";
import { decryptGuardrailsWords, decryptStateWords, guardrailsCommitment, sharedX } from "./crypto.js";
import { TyphoonError, decodeGuardrails, decodeSpendState, findService, hasUsdcLimits, } from "./guardrails.js";
import { decodeAgentRecord } from "./trading.js";
import { serviceByKind, serviceMode } from "./services.js";
const big = (x) => BigInt(num.toHex(x));
const hexOf = (x) => `0x${x.toString(16)}`;
/**
 * Decrypts the guardrails committed to `owner` (the vault's owner public key) with the vault's viewing key, as the derive does.
 * `TY_GUARDRAILS_CORRUPT` when the commitment does not match: a wrong key or owner, or a tampered
 * ciphertext.
 */
export function decryptGuardrails(p) {
    const { ephemeralPubkey, salt, commitment, ciphertext } = p.encrypted;
    let shared;
    try {
        shared = sharedX(big(p.viewingKey), ephemeralPubkey);
    }
    catch {
        throw new TyphoonError("TY_GUARDRAILS_CORRUPT", "R is not on the curve");
    }
    const plaintext = decryptGuardrailsWords(ciphertext, shared, salt);
    if (guardrailsCommitment(shared, salt, big(p.owner), plaintext) !== commitment) {
        throw new TyphoonError("TY_GUARDRAILS_CORRUPT");
    }
    return decodeGuardrails(plaintext);
}
/** Decrypts slot `index` of the vault's spend record (`identityKey` as in `computeIdentityKey`). */
export function decryptSpendState(identityKey, index, slot) {
    if (slot.salt === 0n)
        throw new TyphoonError("TY_STATE_MALFORMED", `slot ${index} was never written`);
    return decodeSpendState(decryptStateWords(slot.encState, identityKey, index, slot.salt));
}
/** The agent's spend state and, while trading rules are in force, its trading record (trading.js). */
export function decryptAgentRecord(identityKey, index, slot) {
    if (slot.salt === 0n)
        throw new TyphoonError("TY_STATE_MALFORMED", `slot ${index} was never written`);
    return decodeAgentRecord(decryptStateWords(slot.encState, identityKey, index, slot.salt));
}
/** First block of the window `block` falls in (`window_start`): windows are fixed epochs. */
export function windowStart(policy, block) {
    return block - (block % policy.windowBlocks);
}
/**
 * Whether the record's count and totals still count at `block` (`apply_spend`): while its last
 * payment is in the current window, whatever window length was set when it was made.
 */
function carriesOver(policy, state, block) {
    return state.lastBlock >= windowStart(policy, block);
}
/**
 * The guardrails derive's checks on one payment or interaction at `block`, in its order
 * (`assert_agent_active`, recipients, withdrawals, the interaction, then `apply_spend`). Returns
 * the next spend record, or throws the `TyphoonError` the proof would fail with, its detail saying
 * what the limit is.
 */
/**
 * `recipient_usdc_limit`: the tightest own limit (USDC base units) among the listed addresses a
 * payment reaches, if any has one. Only while the allowlist is on.
 */
export function recipientUsdcLimit(policy, paid) {
    const limits = policy.recipientMaxUsdcPerTx ?? [];
    if (!policy.enforceAllowlist || limits.length === 0)
        return undefined;
    let tightest;
    // Every entry of an address counts, as in the derive: listed twice, the tighter limit holds.
    for (const r of paid) {
        policy.recipients.forEach((listed, j) => {
            const limit = listed === r ? limits[j] : 0n;
            if (limit !== 0n && (tightest === undefined || limit < tightest))
                tightest = limit;
        });
    }
    return tightest;
}
/**
 * Everyone a payment reaches, as the derive counts them: its recipients and a bridge out's (not a
 * real-world service's wallet: the service's own limits hold for it).
 */
export function paidBy(payment, policy) {
    const bridged = payment.bridgeOut && !(policy && findService(policy, payment.bridgeOut.mintRecipient)) ? [payment.bridgeOut.mintRecipient] : [];
    return [...payment.recipients, ...bridged];
}
/**
 * The registry's `bridge_service`: where a bridge out may go. A wallet of one of the owner's
 * real-world services (returned): on Base only. Anything else: withdrawals allowed and a listed
 * recipient. Either way an EVM address.
 */
export function bridgeService(policy, mintRecipient, destinationDomain) {
    if (mintRecipient >= EVM_ADDRESS_BOUND)
        throw new TyphoonError("TY_EVM_RECIPIENT_TOO_WIDE", hexOf(mintRecipient));
    const service = findService(policy, mintRecipient);
    if (service) {
        if (Number(destinationDomain) !== BASE_CCTP_DOMAIN)
            throw new TyphoonError("TY_SERVICE_WRONG_CHAIN");
        return service;
    }
    if (!policy.allowWithdraw)
        throw new TyphoonError("TY_WITHDRAW_NOT_ALLOWED");
    checkBridgeRecipient(policy, mintRecipient);
    return undefined;
}
/** The registry's `assert_bridge_recipient`: an EVM recipient must be listed like any address. */
export function checkBridgeRecipient(policy, mintRecipient) {
    if (policy.enforceAllowlist && !policy.recipients.includes(mintRecipient)) {
        throw new TyphoonError("TY_RECIPIENT_NOT_ALLOWED", hexOf(mintRecipient));
    }
}
/**
 * The registry's checks on a call outside the guardrails derive (`check_agent_protocol`, and for a
 * bridge out's release `check_agent_release`): the agent active, the protocol listed, and for a
 * release withdrawals still allowed and the recipient still listed.
 */
export function checkProtocolUse(policy, block, protocol, release) {
    if (policy.expiryBlock !== 0n && block > policy.expiryBlock) {
        throw new TyphoonError("TY_AGENT_EXPIRED", `expired after block ${policy.expiryBlock}`);
    }
    if (!policy.protocols.includes(protocol))
        throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(protocol));
    if (release)
        bridgeService(policy, release.mintRecipient, release.destinationDomain);
}
export function checkPayment(policy, prev, block, payment) {
    if (policy.expiryBlock !== 0n && block > policy.expiryBlock) {
        throw new TyphoonError("TY_AGENT_EXPIRED", `expired after block ${policy.expiryBlock}`);
    }
    for (const recipient of payment.recipients) {
        if (policy.enforceAllowlist && !policy.recipients.includes(recipient)) {
            throw new TyphoonError("TY_RECIPIENT_NOT_ALLOWED", hexOf(recipient));
        }
    }
    if (payment.withdraws && !policy.allowWithdraw)
        throw new TyphoonError("TY_WITHDRAW_NOT_ALLOWED");
    // `add_outflow`: one entry per token.
    const outflows = [];
    for (const { token, amount } of payment.outflows) {
        const entry = outflows.find((e) => e.token === token);
        if (entry)
            entry.amount += amount;
        else
            outflows.push({ token, amount });
        if ((entry?.amount ?? amount) > U128_MAX)
            throw new TyphoonError("TY_AMOUNT_OVERFLOW");
    }
    // A contract interaction: a listed protocol, a non-zero amount and minimum, a rule for what comes
    // back, its input counted in the outflows. (Its value check, `is_fair_exchange`, needs the kept
    // prices: `TyphoonAgent.checkGuardrails` runs it.)
    const call = payment.interaction;
    if (call) {
        if (!policy.protocols.includes(call.adapter))
            throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(call.adapter));
        if (call.amountIn === 0n || call.minOut === 0n)
            throw new TyphoonError("TY_INTERACTION_MALFORMED");
        if (payment.trade) {
            // Under trading rules every protocol use is a buy or a sale against USDC; the trading
            // rules govern it (trading.js, `checkTrade`), not the token rules.
            const usdc = payment.trade.usdc;
            const buy = call.tokenIn === usdc && call.tokenOut !== usdc;
            const sell = call.tokenOut === usdc && call.tokenIn !== usdc;
            if (!buy && !sell)
                throw new TyphoonError("TY_NOT_A_TRADE", `${hexOf(call.tokenIn)} for ${hexOf(call.tokenOut)}`);
            // A trade moves its input and Typhoon's fee, nothing else: no payment or withdrawal beside it.
            if (payment.recipients.length > 0 || payment.withdraws)
                throw new TyphoonError("TY_NOT_A_TRADE", "a trade sends nothing else out of the vault: make the payment on its own");
        }
        else if (!policy.tokenRules.some((r) => r.token === call.tokenOut) && !hasUsdcLimits(policy)) {
            throw new TyphoonError("TY_TOKEN_NOT_ALLOWED", `${hexOf(call.tokenOut)} (what the swap would return)`);
        }
        if ((outflows.find((o) => o.token === call.tokenIn)?.amount ?? 0n) < call.amountIn) {
            throw new TyphoonError("TY_PAYMENT_MISMATCH", "the interaction's input is not counted");
        }
        if (payment.trade) {
            // A trade's input is not spent (`without_trade_input`): what comes back stays in the vault.
            const i = outflows.findIndex((o) => o.token === call.tokenIn);
            outflows[i] = { token: call.tokenIn, amount: outflows[i].amount - call.amountIn };
            if (outflows[i].amount === 0n)
                outflows.splice(i, 1);
        }
    }
    // A bridge out: a listed bridge, a fee below the amount, then a real-world service's wallet (on
    // Base) or a withdrawal (withdrawals allowed, a listed recipient when the list is on), its
    // amount counted in the outflows.
    const bridge = payment.bridgeOut;
    let service;
    if (bridge) {
        if (!policy.protocols.includes(bridge.adapter))
            throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(bridge.adapter));
        if (bridge.amount === 0n || bridge.maxFee >= bridge.amount)
            throw new TyphoonError("TY_INTERACTION_MALFORMED", "the fee must be below the amount");
        service = bridgeService(policy, bridge.mintRecipient, bridge.destinationDomain);
        if ((outflows.find((o) => o.token === bridge.token)?.amount ?? 0n) < bridge.amount) {
            throw new TyphoonError("TY_PAYMENT_MISMATCH", "the bridged amount is not counted");
        }
    }
    // A shadow account's funding: listed Shadow Accounts, a non-zero amount, counted in the outflows.
    const funding = payment.fundShadow;
    if (funding) {
        if (!policy.protocols.includes(funding.anonymizer))
            throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(funding.anonymizer));
        if (funding.amount === 0n)
            throw new TyphoonError("TY_INTERACTION_MALFORMED");
        if ((outflows.find((o) => o.token === funding.token)?.amount ?? 0n) < funding.amount) {
            throw new TyphoonError("TY_PAYMENT_MISMATCH", "the funding is not counted");
        }
    }
    // The whole payment, all tokens, in USDC value (priced as the limits for all tokens are).
    const valueOf = () => {
        let value = 0n;
        for (const outflow of outflows) {
            const priced = payment.usdcValues.find((v) => v.token === outflow.token);
            if (!priced)
                throw new TyphoonError("TY_TOKEN_NOT_PRICED", hexOf(outflow.token));
            value += priced.amount;
        }
        return value;
    };
    // A listed address's own limit.
    const limit = recipientUsdcLimit(policy, paidBy(payment, policy));
    if (limit !== undefined && payment.usdcValues) {
        const value = valueOf();
        if (value > limit) {
            throw new TyphoonError("TY_RECIPIENT_MAX_PER_TX", `at most ${limit} USDC units per payment to this address, this one is worth ${value}`);
        }
    }
    // A real-world purchase: within the service's max per purchase; above what the agent may spend
    // there on its own, only with an approval of the owner's that covers it (`payment.approval`,
    // which `TyphoonAgent.checkGuardrails` looks up as the derive does).
    if (service && payment.usdcValues) {
        const value = valueOf();
        if (value > service.maxUsdcPerPurchase) {
            throw new TyphoonError("TY_SERVICE_MAX_PER_PURCHASE", `at most ${service.maxUsdcPerPurchase} USDC units per purchase, this one is worth ${value}`);
        }
        if (value > service.autoMaxUsdc && !(payment.approval && value <= payment.approval.maxUsdc)) {
            throw new TyphoonError("TY_APPROVAL_REQUIRED", `worth ${value} USDC units, above the ${service.autoMaxUsdc} the agent may spend on its own`);
        }
    }
    // `apply_spend`.
    const resets = `resets at block ${windowStart(policy, block) + policy.windowBlocks}`;
    const carries = carriesOver(policy, prev, block);
    const count = carries ? prev.txCount : 0;
    const spent = carries ? prev.spent : [];
    const prevUsdc = carries ? (prev.usdcSpent ?? 0n) : 0n;
    const max = policy.maxTxsPerWindow;
    if (max !== 0 && count + 1 > max) {
        throw new TyphoonError("TY_RATE_LIMIT_EXCEEDED", `${max} payments per window; ${resets}`);
    }
    let txUsdc = 0n;
    let usesUsdcLimits = false;
    for (const outflow of outflows) {
        const rule = policy.tokenRules.find((r) => r.token === outflow.token);
        if (!rule) {
            // No rule of its own: the limits for all tokens, in USDC value.
            if (!hasUsdcLimits(policy))
                throw new TyphoonError("TY_TOKEN_NOT_ALLOWED", hexOf(outflow.token));
            usesUsdcLimits = true;
            if (payment.usdcValues) {
                const value = payment.usdcValues.find((v) => v.token === outflow.token);
                if (!value)
                    throw new TyphoonError("TY_TOKEN_NOT_PRICED", hexOf(outflow.token));
                txUsdc += value.amount;
            }
            continue;
        }
        if (outflow.amount > rule.maxPerTx) {
            throw new TyphoonError("TY_MAX_PER_TX_EXCEEDED", `at most ${rule.maxPerTx} per payment`);
        }
    }
    const usdcSpent = prevUsdc + txUsdc;
    if (usesUsdcLimits) {
        const perTx = policy.usdcMaxPerTx ?? 0n;
        const perWindow = policy.usdcMaxPerWindow ?? 0n;
        if (txUsdc > perTx)
            throw new TyphoonError("TY_USDC_MAX_PER_TX", `at most ${perTx} USDC units per payment, this one is worth ${txUsdc}`);
        if (usdcSpent > perWindow) {
            const left = prevUsdc < perWindow ? perWindow - prevUsdc : 0n;
            throw new TyphoonError("TY_USDC_MAX_PER_WINDOW", `${left} USDC units left this window; ${resets}`);
        }
    }
    const next = [];
    for (const rule of policy.tokenRules) {
        const before = spent.find((e) => e.token === rule.token)?.amount ?? 0n;
        const out = outflows.find((o) => o.token === rule.token)?.amount ?? 0n;
        const total = before + out;
        if (total > U128_MAX)
            throw new TyphoonError("TY_AMOUNT_OVERFLOW");
        // Only a token this payment sends is held to its window limit.
        if (out !== 0n && total > rule.maxPerWindow) {
            const left = before < rule.maxPerWindow ? rule.maxPerWindow - before : 0n;
            throw new TyphoonError("TY_MAX_PER_WINDOW_EXCEEDED", `${left} left this window; ${resets}`);
        }
        next.push({ token: rule.token, amount: total });
    }
    // Totals of tokens whose rule the owner removed are kept while there is room.
    for (const entry of spent) {
        if (next.length === MAX_TOKEN_RULES)
            break;
        if (entry.amount !== 0n && !policy.tokenRules.some((r) => r.token === entry.token))
            next.push({ ...entry });
    }
    return { lastBlock: block, txCount: count + 1, spent: next, ...(usdcSpent !== 0n ? { usdcSpent } : {}) };
}
/**
 * What the agent may still do at `block`, by the rules the derive enforces (`apply_spend`):
 * windows are fixed epochs `block / windowBlocks`, and once the record's last payment is before
 * the current window, the payment count and every running total reset. `paused` and
 * `agentActive` come from the vault, `agentsPaused` from the registry (`TyphoonAgent.status`).
 */
export function computeLimits(policy, state, at) {
    const { block } = at;
    const carries = carriesOver(policy, state, block);
    const paymentsThisWindow = carries ? state.txCount : 0;
    const spentOf = (token) => (carries ? state.spent.find((e) => e.token === token)?.amount : undefined) ?? 0n;
    const tokens = policy.tokenRules.map((rule) => {
        const spent = spentOf(rule.token);
        return {
            token: rule.token,
            maxPerPayment: rule.maxPerTx,
            maxPerWindow: rule.maxPerWindow,
            spentThisWindow: spent,
            leftThisWindow: spent < rule.maxPerWindow ? rule.maxPerWindow - spent : 0n,
            maxPaymentNow: 0n,
        };
    });
    const max = policy.maxTxsPerWindow;
    const paymentsLeft = max === 0 ? undefined : Math.max(0, max - paymentsThisWindow);
    // What stops every payment, in the order the pool meets it: the derive runs first (the brake,
    // expiry, the payment count), then the vault (pause, agent key). A running total above a limit
    // the owner has since lowered stops only that token (its `maxPaymentNow` is 0).
    const blockedBy = at.agentsPaused
        ? "TY_AGENTS_PAUSED"
        : at.paused
            ? "TY_PAUSED"
            : at.agentActive === false
                ? "TY_NO_AGENT"
                : policy.expiryBlock !== 0n && block > policy.expiryBlock
                    ? "TY_AGENT_EXPIRED"
                    : paymentsLeft === 0
                        ? "TY_RATE_LIMIT_EXCEEDED"
                        : undefined;
    let usdc;
    if (hasUsdcLimits(policy)) {
        const perTx = policy.usdcMaxPerTx ?? 0n;
        const perWindow = policy.usdcMaxPerWindow ?? 0n;
        const spent = carries ? (state.usdcSpent ?? 0n) : 0n;
        usdc = {
            maxPerPayment: perTx,
            maxPerWindow: perWindow,
            spentThisWindow: spent,
            leftThisWindow: spent < perWindow ? perWindow - spent : 0n,
            maxPaymentNow: 0n,
        };
    }
    if (blockedBy === undefined) {
        for (const t of tokens)
            t.maxPaymentNow = t.maxPerPayment < t.leftThisWindow ? t.maxPerPayment : t.leftThisWindow;
        if (usdc)
            usdc.maxPaymentNow = usdc.maxPerPayment < usdc.leftThisWindow ? usdc.maxPerPayment : usdc.leftThisWindow;
    }
    return {
        block,
        canPay: blockedBy === undefined,
        ...(blockedBy === undefined ? {} : { blockedBy }),
        expiryBlock: policy.expiryBlock,
        windowBlocks: policy.windowBlocks,
        nextWindowBlock: windowStart(policy, block) + policy.windowBlocks,
        maxPaymentsPerWindow: max,
        paymentsThisWindow,
        ...(paymentsLeft === undefined ? {} : { paymentsLeft }),
        allowWithdraw: policy.allowWithdraw,
        ...(policy.enforceAllowlist ? { recipients: [...policy.recipients] } : {}),
        ...(policy.enforceAllowlist && policy.recipientMaxUsdcPerTx?.some((l) => l !== 0n)
            ? {
                recipientLimits: policy.recipients.flatMap((address, j) => {
                    const limit = policy.recipientMaxUsdcPerTx?.[j] ?? 0n;
                    return limit !== 0n ? [{ address, maxPerPaymentUsdc: limit }] : [];
                }),
            }
            : {}),
        tokens,
        ...(usdc ? { usdc } : {}),
        protocols: [...policy.protocols],
        services: (policy.realWorld ?? []).map((s) => ({ ...s, mode: serviceMode(s) })),
    };
}
/** A block number as a JSON number (a decimal string past 2^53). */
const blockOf = (x) => (x <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(x) : x.toString());
/**
 * The limits as `typhoon-agent limits` prints them for the agent: amounts in base units as decimal
 * strings, addresses as hex, blocks as numbers, `null` for "never" or "unlimited".
 */
/** Seconds as a plain duration. */
const secs = (n) => (n === 0n ? null : n.toString());
/**
 * The trading rules in force and where the agent stands (trading.js, `tradingView`): USD amounts
 * with 6 decimals, times in seconds (Unix), shares in basis points.
 */
export function tradingReport({ view, now }) {
    const r = view.rules;
    const usd = (n) => n.toString();
    return {
        // What the agent may buy: only the listed tokens, or any but them.
        tokens: { [r.blockList ? "blocked" : "allowed"]: r.tokens.map(hexOf) },
        buysNeedApproval: r.auto ? `above ${usd(r.autoMaxUsd)}` : "always",
        noWithdrawals: r.noWithdrawals,
        bank: usd(r.bankUsd),
        positionSize: { usd: r.sizeUsd === 0n ? null : usd(r.sizeUsd), bankBps: r.sizeBps || null, riskBps: r.riskBps || null, winsGrow: r.winsGrow },
        maxExposureBps: r.exposureBps || null,
        maxPositions: r.maxPositions,
        noAdds: r.noAdds,
        slippageBps: r.slippageBps,
        dailyLoss: { usd: r.dayLossUsd === 0n ? null : usd(r.dayLossUsd), bps: r.dayLossBps || null, dayStartsAtSecond: r.dayStartSecs },
        lossStreak: r.streakLosses ? { losses: r.streakLosses, pauseSecs: secs(r.streakPauseSecs) } : null,
        reentry: { cooldownSecs: secs(r.reentrySecs), untilNextDay: r.reentrySameDay },
        drawdownStopBps: r.drawdownBps || null,
        lateFilterBps: r.lateBps || null,
        minLiquidityUsd: r.minLiquidityUsd === 0n ? null : usd(r.minLiquidityUsd),
        stops: {
            stopBps: r.stopBps || null, dailyRangeTenths: r.stopRangeTenths || null, breakevenBps: r.breakevenBps || null,
            trail: r.trailBps ? { startBps: r.trailStartBps, bps: r.trailBps } : null,
            timeStop: r.timeStopSecs ? { secs: secs(r.timeStopSecs), gainBps: r.timeStopGainBps } : null,
            flat: r.flatSecs ? { secs: secs(r.flatSecs), bandBps: r.flatBandBps } : null,
            maxHoldSecs: secs(r.maxHoldSecs), drainBps: r.drainBps || null,
        },
        now: now.toString(),
        equity: usd(view.equity),
        high: usd(view.hwm),
        realized: usd(view.realized),
        today: usd(view.dayResult),
        ...(view.dayCap !== undefined ? { dailyCap: usd(view.dayCap), dailyCapLeft: usd(view.dayCapLeft ?? 0n) } : {}),
        ...(view.drawdownFloor !== undefined ? { drawdownFloor: usd(view.drawdownFloor) } : {}),
        drawdownStopped: view.ddStopped,
        restartPending: view.restartPending,
        lossStreak: view.streak,
        ...(view.pausedUntil !== undefined ? { pausedUntil: view.pausedUntil.toString() } : {}),
        cooldowns: view.cooldowns.map((c) => ({ token: hexOf(c.token), until: c.until.toString() })),
        positions: view.positions.map((q) => ({
            token: hexOf(q.token),
            amount: q.qty.toString(),
            cost: usd(q.cost),
            openedAt: q.openedAt.toString(),
            ...(q.valueUsd !== undefined ? { value: usd(q.valueUsd), result: usd(q.openPnl) } : {}),
            ...(q.stopHit ? { stopHit: q.stopHit } : {}),
        })),
        // While a stop is hit, the agent may only sell that position.
        mustSellFirst: view.locked,
        buysStopped: view.buysStopped,
        ...(view.buysNeedApproval ? { buysNeedApprovalNow: view.buysNeedApproval } : {}),
    };
}
export function limitsReport(l) {
    return {
        ...(l.trading ? { trading: tradingReport(l.trading) } : {}),
        block: blockOf(l.block),
        canPay: l.canPay,
        ...(l.blockedBy ? { blockedBy: l.blockedBy, reason: new TyphoonError(l.blockedBy).message } : {}),
        expiryBlock: l.expiryBlock === 0n ? null : blockOf(l.expiryBlock),
        window: {
            blocks: blockOf(l.windowBlocks),
            resetsAtBlock: blockOf(l.nextWindowBlock),
            blocksUntilReset: blockOf(l.nextWindowBlock - l.block),
            paymentsMade: l.paymentsThisWindow,
            paymentsLeft: l.paymentsLeft ?? null,
        },
        tokens: l.tokens.map((t) => ({
            token: hexOf(t.token),
            maxPerPayment: t.maxPerPayment.toString(),
            maxPerWindow: t.maxPerWindow.toString(),
            spentThisWindow: t.spentThisWindow.toString(),
            leftThisWindow: t.leftThisWindow.toString(),
            maxPaymentNow: t.maxPaymentNow.toString(),
        })),
        // Any other token the registry can price, within these USDC values (6 decimals), across tokens.
        ...(l.usdc
            ? {
                allOtherTokensInUsdc: {
                    maxPerPayment: l.usdc.maxPerPayment.toString(),
                    maxPerWindow: l.usdc.maxPerWindow.toString(),
                    spentThisWindow: l.usdc.spentThisWindow.toString(),
                    leftThisWindow: l.usdc.leftThisWindow.toString(),
                    maxPaymentNow: l.usdc.maxPaymentNow.toString(),
                },
            }
            : {}),
        recipients: l.recipients ? l.recipients.map(hexOf) : "any",
        // Recipients with a limit of their own: one payment to them may be worth at most this, in
        // USDC units (6 decimals), all tokens together.
        recipientLimits: (l.recipientLimits ?? []).map((r) => ({ address: hexOf(r.address), maxPerPaymentInUsdc: r.maxPerPaymentUsdc.toString() })),
        // The owner's names for some of those recipients: pay one with `--to <name>`.
        contacts: (l.contacts ?? []).map((c) => ({ name: c.name, address: hexOf(c.address) })),
        withdrawAllowed: l.allowWithdraw,
        // A swap or stake spends from the token limits above, like a payment.
        protocols: l.protocols.map(hexOf),
        // The real-world services (Laso) the owner turned on, each paid from its own wallet on Base:
        // the most one purchase may cost (USDC units, Circle's fee included) and what the agent may
        // buy without asking (ask: every purchase needs the owner's approval; auto-up-to: above
        // maxWithoutApproval; auto: never).
        realWorldServices: (l.services ?? []).map((s) => ({
            service: serviceByKind(s.kind)?.id ?? `kind-${s.kind}`,
            wallet: `0x${s.wallet.toString(16).padStart(40, "0")}`,
            maxPerPurchase: s.maxUsdcPerPurchase.toString(),
            mode: s.mode,
            maxWithoutApproval: s.autoMaxUsdc.toString(),
        })),
    };
}
