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

import { type BigNumberish, num } from "starknet";
import type { EncryptedGuardrails, StateSlot } from "./chain.ts";
import type { Contact } from "./contacts.ts";
import { MAX_TOKEN_RULES, U128_MAX } from "./constants.ts";
import { decryptGuardrailsWords, decryptStateWords, guardrailsCommitment, sharedX } from "./crypto.ts";
import {
  type Guardrails,
  type SpendState,
  type TokenAmount,
  TyphoonError,
  type TyphoonErrorCode,
  decodeGuardrails,
  decodeSpendState,
  hasUsdcLimits,
} from "./guardrails.ts";
import { type TradingRecord, decodeAgentRecord } from "./trading.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const hexOf = (x: bigint): string => `0x${x.toString(16)}`;

/**
 * Decrypts the guardrails committed to `owner` (the vault's owner public key) with the vault's viewing key, as the derive does.
 * `TY_GUARDRAILS_CORRUPT` when the commitment does not match: a wrong key or owner, or a tampered
 * ciphertext.
 */
export function decryptGuardrails(p: {
  owner: BigNumberish;
  viewingKey: BigNumberish;
  encrypted: EncryptedGuardrails;
}): Guardrails {
  const { ephemeralPubkey, salt, commitment, ciphertext } = p.encrypted;
  let shared: bigint;
  try {
    shared = sharedX(big(p.viewingKey), ephemeralPubkey);
  } catch {
    throw new TyphoonError("TY_GUARDRAILS_CORRUPT", "R is not on the curve");
  }
  const plaintext = decryptGuardrailsWords(ciphertext, shared, salt);
  if (guardrailsCommitment(shared, salt, big(p.owner), plaintext) !== commitment) {
    throw new TyphoonError("TY_GUARDRAILS_CORRUPT");
  }
  return decodeGuardrails(plaintext);
}

/** Decrypts slot `index` of the vault's spend record (`identityKey` as in `computeIdentityKey`). */
export function decryptSpendState(identityKey: bigint, index: bigint, slot: StateSlot): SpendState {
  if (slot.salt === 0n) throw new TyphoonError("TY_STATE_MALFORMED", `slot ${index} was never written`);
  return decodeSpendState(decryptStateWords(slot.encState, identityKey, index, slot.salt));
}

/** Decrypts slot `index` of the agent's record whole: the spend state and, while trading rules are in force, the trading record. */
export function decryptAgentRecord(identityKey: bigint, index: bigint, slot: StateSlot): { state: SpendState; trading?: TradingRecord } {
  if (slot.salt === 0n) throw new TyphoonError("TY_STATE_MALFORMED", `slot ${index} was never written`);
  return decodeAgentRecord(decryptStateWords(slot.encState, identityKey, index, slot.salt));
}

/** What one payment or interaction does, as the agent declares it (`GuardedPayment` without its slot). */
export interface PaymentToCheck {
  outflows: TokenAmount[];
  recipients: bigint[];
  withdraws: boolean;
  /** A contract interaction's protocol call (its calldata is not checked by the guardrails). */
  interaction?: { adapter: bigint; tokenIn: bigint; amountIn: bigint; tokenOut: bigint; minOut: bigint };
  /** A bridge out's reservation: a withdrawal to `mintRecipient` on another chain. */
  bridgeOut?: { adapter: bigint; token: bigint; amount: bigint; mintRecipient: bigint; maxFee: bigint };
  /** A shadow account's funding (the derive also checks the account is the vault's own). */
  fundShadow?: { anonymizer: bigint; token: bigint; amount: bigint };
  /**
   * The USDC value of each outflow token without a rule — and of every outflow token when the
   * payment reaches an address with a limit of its own — priced as the derive prices it
   * (`TyphoonReader.usdcValueOf` at the proving block). Without it, those limits are not checked
   * here (the proof still checks them).
   */
  usdcValues?: TokenAmount[];
}

/** First block of the window `block` falls in (`window_start`): windows are fixed epochs. */
export function windowStart(policy: Guardrails, block: bigint): bigint {
  return block - (block % policy.windowBlocks);
}

/**
 * Whether the record's count and totals still count at `block` (`apply_spend`): while its last
 * payment is in the current window, whatever window length was set when it was made.
 */
function carriesOver(policy: Guardrails, state: SpendState, block: bigint): boolean {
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
export function recipientUsdcLimit(policy: Guardrails, paid: bigint[]): bigint | undefined {
  const limits = policy.recipientMaxUsdcPerTx ?? [];
  if (!policy.enforceAllowlist || limits.length === 0) return undefined;
  let tightest: bigint | undefined;
  // Every entry of an address counts, as in the derive: listed twice, the tighter limit holds.
  for (const r of paid) {
    policy.recipients.forEach((listed, j) => {
      const limit = listed === r ? limits[j] : 0n;
      if (limit !== 0n && (tightest === undefined || limit < tightest)) tightest = limit;
    });
  }
  return tightest;
}

/** Everyone a payment reaches, as the derive counts them: its recipients and a bridge out's. */
export function paidBy(payment: PaymentToCheck): bigint[] {
  return [...payment.recipients, ...(payment.bridgeOut ? [payment.bridgeOut.mintRecipient] : [])];
}

/** The registry's `assert_bridge_recipient`: an EVM recipient must be listed like any address. */
export function checkBridgeRecipient(policy: Guardrails, mintRecipient: bigint): void {
  if (policy.enforceAllowlist && !policy.recipients.includes(mintRecipient)) {
    throw new TyphoonError("TY_RECIPIENT_NOT_ALLOWED", hexOf(mintRecipient));
  }
}

/**
 * The registry's checks on a call outside the guardrails derive (`check_agent_protocol`, and for a
 * bridge out's release `check_agent_release`): the agent active, the protocol listed, and for a
 * release withdrawals still allowed and the recipient still listed.
 */
export function checkProtocolUse(policy: Guardrails, block: bigint, protocol: bigint, release?: { mintRecipient: bigint }): void {
  if (policy.expiryBlock !== 0n && block > policy.expiryBlock) {
    throw new TyphoonError("TY_AGENT_EXPIRED", `expired after block ${policy.expiryBlock}`);
  }
  if (!policy.protocols.includes(protocol)) throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(protocol));
  if (release) {
    if (!policy.allowWithdraw) throw new TyphoonError("TY_WITHDRAW_NOT_ALLOWED");
    checkBridgeRecipient(policy, release.mintRecipient);
  }
}

export function checkPayment(policy: Guardrails, prev: SpendState, block: bigint, payment: PaymentToCheck): SpendState {
  if (policy.expiryBlock !== 0n && block > policy.expiryBlock) {
    throw new TyphoonError("TY_AGENT_EXPIRED", `expired after block ${policy.expiryBlock}`);
  }
  for (const recipient of payment.recipients) {
    if (policy.enforceAllowlist && !policy.recipients.includes(recipient)) {
      throw new TyphoonError("TY_RECIPIENT_NOT_ALLOWED", hexOf(recipient));
    }
  }
  if (payment.withdraws && !policy.allowWithdraw) throw new TyphoonError("TY_WITHDRAW_NOT_ALLOWED");
  // `add_outflow`: one entry per token.
  const outflows: TokenAmount[] = [];
  for (const { token, amount } of payment.outflows) {
    const entry = outflows.find((e) => e.token === token);
    if (entry) entry.amount += amount;
    else outflows.push({ token, amount });
    if ((entry?.amount ?? amount) > U128_MAX) throw new TyphoonError("TY_AMOUNT_OVERFLOW");
  }
  // A contract interaction: a listed protocol, a non-zero amount and minimum, a rule for what comes
  // back, its input counted in the outflows. (Its value check, `is_fair_exchange`, needs the kept
  // prices: `TyphoonAgent.checkGuardrails` runs it.)
  const call = payment.interaction;
  if (call) {
    if (!policy.protocols.includes(call.adapter)) throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(call.adapter));
    if (call.amountIn === 0n || call.minOut === 0n) throw new TyphoonError("TY_INTERACTION_MALFORMED");
    if (!policy.tokenRules.some((r) => r.token === call.tokenOut) && !hasUsdcLimits(policy)) {
      throw new TyphoonError("TY_TOKEN_NOT_ALLOWED", `${hexOf(call.tokenOut)} (what the swap would return)`);
    }
    if ((outflows.find((o) => o.token === call.tokenIn)?.amount ?? 0n) < call.amountIn) {
      throw new TyphoonError("TY_PAYMENT_MISMATCH", "the interaction's input is not counted");
    }
  }
  // A bridge out: a listed bridge, withdrawals allowed, a fee below the amount, a listed recipient
  // (when the list is on), its amount counted in the outflows.
  const bridge = payment.bridgeOut;
  if (bridge) {
    if (!policy.protocols.includes(bridge.adapter)) throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(bridge.adapter));
    if (!policy.allowWithdraw) throw new TyphoonError("TY_WITHDRAW_NOT_ALLOWED");
    if (bridge.amount === 0n || bridge.maxFee >= bridge.amount) throw new TyphoonError("TY_INTERACTION_MALFORMED", "the fee must be below the amount");
    checkBridgeRecipient(policy, bridge.mintRecipient);
    if ((outflows.find((o) => o.token === bridge.token)?.amount ?? 0n) < bridge.amount) {
      throw new TyphoonError("TY_PAYMENT_MISMATCH", "the bridged amount is not counted");
    }
  }
  // A shadow account's funding: listed Shadow Accounts, a non-zero amount, counted in the outflows.
  const funding = payment.fundShadow;
  if (funding) {
    if (!policy.protocols.includes(funding.anonymizer)) throw new TyphoonError("TY_PROTOCOL_NOT_ALLOWED", hexOf(funding.anonymizer));
    if (funding.amount === 0n) throw new TyphoonError("TY_INTERACTION_MALFORMED");
    if ((outflows.find((o) => o.token === funding.token)?.amount ?? 0n) < funding.amount) {
      throw new TyphoonError("TY_PAYMENT_MISMATCH", "the funding is not counted");
    }
  }
  // A listed address's own limit: the whole payment, all tokens, in USDC value.
  const limit = recipientUsdcLimit(policy, paidBy(payment));
  if (limit !== undefined && payment.usdcValues) {
    let value = 0n;
    for (const outflow of outflows) {
      const priced = payment.usdcValues.find((v) => v.token === outflow.token);
      if (!priced) throw new TyphoonError("TY_TOKEN_NOT_PRICED", hexOf(outflow.token));
      value += priced.amount;
    }
    if (value > limit) {
      throw new TyphoonError("TY_RECIPIENT_MAX_PER_TX", `at most ${limit} USDC units per payment to this address, this one is worth ${value}`);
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
      if (!hasUsdcLimits(policy)) throw new TyphoonError("TY_TOKEN_NOT_ALLOWED", hexOf(outflow.token));
      usesUsdcLimits = true;
      if (payment.usdcValues) {
        const value = payment.usdcValues.find((v) => v.token === outflow.token);
        if (!value) throw new TyphoonError("TY_TOKEN_NOT_PRICED", hexOf(outflow.token));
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
    if (txUsdc > perTx) throw new TyphoonError("TY_USDC_MAX_PER_TX", `at most ${perTx} USDC units per payment, this one is worth ${txUsdc}`);
    if (usdcSpent > perWindow) {
      const left = prevUsdc < perWindow ? perWindow - prevUsdc : 0n;
      throw new TyphoonError("TY_USDC_MAX_PER_WINDOW", `${left} USDC units left this window; ${resets}`);
    }
  }
  const next: TokenAmount[] = [];
  for (const rule of policy.tokenRules) {
    const before = spent.find((e) => e.token === rule.token)?.amount ?? 0n;
    const out = outflows.find((o) => o.token === rule.token)?.amount ?? 0n;
    const total = before + out;
    if (total > U128_MAX) throw new TyphoonError("TY_AMOUNT_OVERFLOW");
    // Only a token this payment sends is held to its window limit.
    if (out !== 0n && total > rule.maxPerWindow) {
      const left = before < rule.maxPerWindow ? rule.maxPerWindow - before : 0n;
      throw new TyphoonError("TY_MAX_PER_WINDOW_EXCEEDED", `${left} left this window; ${resets}`);
    }
    next.push({ token: rule.token, amount: total });
  }
  // Totals of tokens whose rule the owner removed are kept while there is room.
  for (const entry of spent) {
    if (next.length === MAX_TOKEN_RULES) break;
    if (entry.amount !== 0n && !policy.tokenRules.some((r) => r.token === entry.token)) next.push({ ...entry });
  }
  return { lastBlock: block, txCount: count + 1, spent: next, ...(usdcSpent !== 0n ? { usdcSpent } : {}) };
}

export interface TokenLimit {
  token: bigint;
  /** Largest single payment of this token. */
  maxPerPayment: bigint;
  /** Largest total of this token per window. */
  maxPerWindow: bigint;
  /** Sent in the current window. */
  spentThisWindow: bigint;
  /** What the window still allows (0 once used up, or if the owner lowered the limit below it). */
  leftThisWindow: bigint;
  /** Largest payment of this token that fits now: min(maxPerPayment, leftThisWindow), 0 when blocked. */
  maxPaymentNow: bigint;
}

export interface Limits {
  /** The block these limits hold at: the proving block of the agent's next payment. */
  block: bigint;
  /** Whether a payment can be made now. If not, `blockedBy` names what stops every payment. */
  canPay: boolean;
  blockedBy?: TyphoonErrorCode;
  /** Last block the agent may act at (0 = never expires). */
  expiryBlock: bigint;
  /** Window length, in blocks. */
  windowBlocks: bigint;
  /** First block of the next window, where the payment count and the running totals reset. */
  nextWindowBlock: bigint;
  /** Payments allowed per window (0 = unlimited). */
  maxPaymentsPerWindow: number;
  paymentsThisWindow: number;
  /** Payments still allowed this window (absent = unlimited). */
  paymentsLeft?: number;
  /** May the agent withdraw to a public address? */
  allowWithdraw: boolean;
  /** The only recipients the agent may pay (absent = anyone). */
  recipients?: bigint[];
  /**
   * The recipients with a limit of their own: the most one payment to them may be worth, in USDC
   * base units (6 decimals), all tokens together.
   */
  recipientLimits?: { address: bigint; maxPerPaymentUsdc: bigint }[];
  /** The owner's names for those recipients ("john" → 0x…), when it gave any. */
  contacts?: Contact[];
  /**
   * The tokens with a limit of their own. Without `usdc`, no other token can leave the vault
   * through the agent.
   */
  tokens: TokenLimit[];
  /**
   * The limits for all other tokens, in USDC base units (6 decimals), when the owner set them: any
   * token the registry can price may go out within them, across tokens.
   */
  usdc?: Omit<TokenLimit, "token">;
  /** The DeFi protocols (STRK20 adapters) the agent may swap or stake through; empty = none. */
  protocols: bigint[];
}

/**
 * What the agent may still do at `block`, by the rules the derive enforces (`apply_spend`):
 * windows are fixed epochs `block / windowBlocks`, and once the record's last payment is before
 * the current window, the payment count and every running total reset. `paused` and
 * `agentActive` come from the vault, `agentsPaused` from the registry (`TyphoonAgent.status`).
 */
export function computeLimits(
  policy: Guardrails,
  state: SpendState,
  at: { block: bigint; paused?: boolean; agentActive?: boolean; agentsPaused?: boolean },
): Limits {
  const { block } = at;
  const carries = carriesOver(policy, state, block);
  const paymentsThisWindow = carries ? state.txCount : 0;
  const spentOf = (token: bigint): bigint =>
    (carries ? state.spent.find((e) => e.token === token)?.amount : undefined) ?? 0n;
  const tokens: TokenLimit[] = policy.tokenRules.map((rule) => {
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
  const blockedBy: TyphoonErrorCode | undefined = at.agentsPaused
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
  let usdc: Omit<TokenLimit, "token"> | undefined;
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
    for (const t of tokens) t.maxPaymentNow = t.maxPerPayment < t.leftThisWindow ? t.maxPerPayment : t.leftThisWindow;
    if (usdc) usdc.maxPaymentNow = usdc.maxPerPayment < usdc.leftThisWindow ? usdc.maxPerPayment : usdc.leftThisWindow;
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
  };
}

/** A block number as a JSON number (a decimal string past 2^53). */
const blockOf = (x: bigint): number | string => (x <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(x) : x.toString());

/**
 * The limits as `typhoon-agent limits` prints them for the agent: amounts in base units as decimal
 * strings, addresses as hex, blocks as numbers, `null` for "never" or "unlimited".
 */
export function limitsReport(l: Limits) {
  return {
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
    recipients: l.recipients ? l.recipients.map(hexOf) : ("any" as const),
    // Recipients with a limit of their own: one payment to them may be worth at most this, in
    // USDC units (6 decimals), all tokens together.
    recipientLimits: (l.recipientLimits ?? []).map((r) => ({ address: hexOf(r.address), maxPerPaymentInUsdc: r.maxPerPaymentUsdc.toString() })),
    // The owner's names for some of those recipients: pay one with `--to <name>`.
    contacts: (l.contacts ?? []).map((c) => ({ name: c.name, address: hexOf(c.address) })),
    withdrawAllowed: l.allowWithdraw,
    // A swap or stake spends from the token limits above, like a payment.
    protocols: l.protocols.map(hexOf),
  };
}
