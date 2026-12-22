// The guardrail policy the human writes, and its encoding (a fixed part, the recipient list, then
// the real-world services) — the plaintext the owner's browser encrypts
// (contracts/src/guardrails.cairo has the same layout).
//
// The owner's browser encodes and encrypts them. The agent decrypts and decodes them with the
// same checks as the derive (`decodeGuardrails`), so it knows its limits (./limits.ts). Only the
// guardrails derive enforces them, inside the proof of every payment and contract interaction.

import {
  EVM_ADDRESS_BOUND,
  FLAG_ALLOW_WITHDRAW,
  FLAG_ENFORCE_ALLOWLIST,
  GUARDRAILS_FIXED_LEN,
  GUARDRAILS_V2_LEN,
  GUARDRAILS_V3_LEN,
  LEGACY_MAX_RECIPIENTS,
  GUARDRAILS_V5,
  GUARDRAILS_V7,
  GUARDRAILS_VERSION,
  MAX_PROTOCOLS,
  MAX_RECIPIENTS,
  MAX_SERVICES,
  SERVICE_LEN,
  MAX_TOKEN_RULES,
  STATE_LEN,
  STATE_V2_LEN,
  U128_MAX,
  USDC_DECIMALS,
  U32_MAX,
  U64_MAX,
} from "./constants.ts";
import { RULES_FIXED_LEN, type TradingRules, decodeTradingRules, encodeTradingRules } from "./trading.ts";

/**
 * Per-token limits, in the token's own units. A token's rule replaces the limits for all tokens for
 * that token. A token with no rule may leave the vault (or be swapped or staked into) only under the
 * limits for all tokens, and only if the registry can price it; without them, not at all.
 */
export interface TokenRule {
  token: bigint;
  /** Largest amount one agent transaction may send out (token base units). */
  maxPerTx: bigint;
  /** Largest total the agent may send out within one window. */
  maxPerWindow: bigint;
}

/**
 * A real-world service the owner lets the agent pay for (a Laso product, `services.ts`), through a
 * bridge out of USDC to the agent's own wallet for that service on Base. The derive lets USDC
 * reach the wallet only while the service is on, up to `maxUsdcPerPurchase` per purchase, and
 * above `autoMaxUsdc` only with the owner's signed approval of that purchase.
 */
export interface RealWorldService {
  /** Which service (`SERVICES` in services.ts): non-zero, each once. */
  kind: number;
  /** The agent's wallet for this service on Base (an EVM address, below 2^160). */
  wallet: bigint;
  /** The most one purchase may cost, in USDC base units (Circle's bridge fee included). Non-zero. */
  maxUsdcPerPurchase: bigint;
  /**
   * Up to this USDC value the agent buys on its own; above it, the owner approves each purchase.
   * 0: "ask me every time"; `maxUsdcPerPurchase`: "on its own".
   */
  autoMaxUsdc: bigint;
}

export interface Guardrails {
  /** Last block the agent may act at (0 = never expires). */
  expiryBlock: bigint;
  /**
   * Window length in blocks; windows are fixed epochs `block / windowBlocks`. A fixed boundary
   * means up to twice a per-window limit can go out in a short stretch around it.
   */
  windowBlocks: bigint;
  /** Agent transactions allowed per window (0 = unlimited). */
  maxTxsPerWindow: number;
  /** May the agent unshield (withdraw to a public address)? */
  allowWithdraw: boolean;
  /** When true the agent may only pay `recipients`. */
  enforceAllowlist: boolean;
  tokenRules: TokenRule[];
  recipients: bigint[];
  /**
   * Each listed address's own limit, by index in `recipients`, in USDC base units (6 decimals):
   * the most one agent transaction paying it may send out, all tokens together (0 = no limit of
   * its own). Absent or empty = none. Priced like the limits for all tokens; only while
   * `enforceAllowlist` is on.
   */
  recipientMaxUsdcPerTx?: bigint[];
  /**
   * The STRK20 adapters (DeFi protocols: swaps, staking, lending) the agent may call in a contract
   * interaction. Empty: none. Within one, the agent picks the route and the least it accepts back;
   * the token limits cap what goes in.
   */
  protocols: bigint[];
  /**
   * Limits for all tokens without their own rule, in USDC base units (6 decimals, "$100" =
   * 100_000_000n): the USDC value one agent transaction may send out in such tokens, and the
   * total per window, across tokens. Both 0 (or absent) = none: only tokens with a rule may leave.
   * Priced inside the proof, at the proving block, with the Ekubo average price the registry kept.
   */
  usdcMaxPerTx?: bigint;
  usdcMaxPerWindow?: bigint;
  /** The real-world services the agent may pay for (version 6). Absent or empty: none. */
  realWorld?: RealWorldService[];
  /**
   * The trading rules (version 7, trading.ts): while set, every protocol use must be a trade
   * against USDC, under the owner's risk controls. Absent: none.
   */
  trading?: TradingRules;
}

export interface TokenAmount {
  token: bigint;
  amount: bigint;
}

/** What the agent has done in a window: its latest spend record, decrypted (`SpendState` in Cairo). */
export interface SpendState {
  /**
   * Proving block of the last agent transaction (0 before the first). Its totals count toward
   * the current window while this block is in it, whatever window length was set before.
   */
  lastBlock: bigint;
  /** Agent transactions in the window of `lastBlock`. */
  txCount: number;
  /** Running total per token in that window. */
  spent: TokenAmount[];
  /** USDC value (6 decimals) sent out in that window in tokens without their own rule (absent = 0). */
  usdcSpent?: bigint;
}

/** The state before the agent's first transaction. */
export const GENESIS_STATE: SpendState = { lastBlock: 0n, txCount: 0, spent: [] };

/** Whether the owner set limits for all tokens (in USDC), so tokens without a rule may be spent. */
export function hasUsdcLimits(policy: Guardrails): boolean {
  return (policy.usdcMaxPerWindow ?? 0n) !== 0n;
}

/** One as a 128.128 fixed point number: the price of USDC in itself. */
export const ONE_X128 = 1n << 128n;

/**
 * The USDC value (6 decimals) of `amount` base units of a token at `priceX128` USDC base units
 * per token base unit (128.128 fixed point: Ekubo's oracle price), USDC having `usdcDecimals`,
 * rounded up: `usdc_value` in guardrails.cairo. One USDC counts as one dollar.
 */
export function usdcValue(amount: bigint, priceX128: bigint, usdcDecimals: number): bigint {
  const product = amount * priceX128;
  const units = (product + ONE_X128 - 1n) >> 128n;
  if (usdcDecimals >= USDC_DECIMALS) {
    const divisor = 10n ** BigInt(usdcDecimals - USDC_DECIMALS);
    return (units + divisor - 1n) / divisor;
  }
  return units * 10n ** BigInt(USDC_DECIMALS - usdcDecimals);
}

/**
 * The most a contract interaction (a swap, a stake, a loan) may lose, in basis points of its
 * input's value at the registry's kept prices: `MAX_INTERACTION_LOSS_BPS` in guardrails.cairo.
 */
export const MAX_INTERACTION_LOSS_BPS = 500n;

/**
 * Whether `minOut` of a token at `priceOutX128` is worth at least `amountIn` of a token at
 * `priceInX128`, less `MAX_INTERACTION_LOSS_BPS` (`is_fair_exchange` in guardrails.cairo, exact).
 * The derive refuses an interaction that is not (`TY_MIN_OUT_TOO_LOW`).
 */
export function isFairExchange(amountIn: bigint, priceInX128: bigint, minOut: bigint, priceOutX128: bigint): boolean {
  return minOut * priceOutX128 * 10_000n >= amountIn * priceInX128 * (10_000n - MAX_INTERACTION_LOSS_BPS);
}

/** An ERC-4626 vault share's price: `assets` of the asset at `assetPriceX128` for `shares`, rounded down (`share_price_x128`). */
export function sharePriceX128(assetPriceX128: bigint, assets: bigint, shares: bigint): bigint {
  return (assetPriceX128 * assets) / shares;
}

/** The contracts' revert reasons. */
export type TyphoonErrorCode =
  // raised by the guardrails derive, inside the proof
  | "TY_AGENT_EXPIRED"
  | "TY_TOKEN_NOT_ALLOWED"
  | "TY_TOKEN_NOT_PRICED"
  | "TY_PRICE_STALE"
  | "TY_USDC_MAX_PER_TX"
  | "TY_USDC_MAX_PER_WINDOW"
  | "TY_RECIPIENT_NOT_ALLOWED"
  | "TY_WITHDRAW_NOT_ALLOWED"
  | "TY_MAX_PER_TX_EXCEEDED"
  | "TY_MAX_PER_WINDOW_EXCEEDED"
  | "TY_RATE_LIMIT_EXCEEDED"
  | "TY_AMOUNT_OVERFLOW"
  | "TY_PROTOCOL_NOT_ALLOWED"
  | "TY_INTERACTION_MALFORMED"
  | "TY_MIN_OUT_TOO_LOW"
  // raised by `refresh_price` when a token's price settings no longer hold (its vault changed asset)
  | "TY_BAD_PRICE_CONFIG"
  // raised by the vault when a bridge out's release does not spend the note reserved for it
  | "TY_NOT_RESERVED"
  // raised by the derive when a shadow account's funding goes to an account that is not the vault's own
  | "TY_SHADOW_ACCOUNT_MISMATCH"
  // raised by the derive for a shadow account funding on an anonymizer Typhoon did not enable
  | "TY_SHADOW_NOT_ENABLED"
  // raised by the derive for a real-world purchase (a bridge out to a service wallet)
  | "TY_SERVICE_MAX_PER_PURCHASE"
  | "TY_SERVICE_WRONG_CHAIN"
  | "TY_APPROVAL_REQUIRED"
  | "TY_EVM_RECIPIENT_TOO_WIDE"
  // raised by `approve_purchase` and the settle of an approved purchase
  | "TY_APPROVAL_EXISTS"
  | "TY_APPROVAL_MALFORMED"
  | "TY_APPROVAL_USED"
  | "TY_GUARDRAILS_UNSET"
  | "TY_GUARDRAILS_CORRUPT"
  | "TY_GUARDRAILS_MALFORMED"
  | "TY_GUARDRAILS_BAD_LEN"
  | "TY_GUARDRAILS_BAD_VERSION"
  | "TY_STATE_MALFORMED"
  | "TY_SLOT_USED"
  | "TY_SLOT_GAP"
  | "TY_IDENTITY_MISMATCH"
  | "TY_NOT_A_VAULT"
  | "TY_DERIVE_ONLY_IN_PROOF"
  // raised by the derive and the settle while the registry's admin has stopped agent payments
  | "TY_AGENTS_PAUSED"
  // raised by the settle of a contract interaction (the protocol's adapter misbehaved or paid too little)
  | "TY_BAD_INTERACTION_OUTPUT"
  | "TY_OUTPUT_BELOW_MINIMUM"
  // raised by the vault, or checked by the SDK before signing
  | "TY_ACTION_FORBIDDEN"
  | "TY_PAYMENT_MISMATCH"
  | "TY_STATE_UPDATE_MISSING"
  | "TY_STATE_UPDATE_DUPLICATE"
  | "TY_STATE_UPDATE_MALFORMED"
  | "TY_WRONG_USER"
  | "TY_WRONG_POOL"
  | "TY_WRONG_SELECTOR"
  | "TY_EXPECTED_ONE_CALL"
  | "TY_BAD_CALLDATA"
  | "TY_VIEWING_KEY_MISMATCH"
  | "TY_PAUSED"
  | "TY_NO_AGENT"
  // raised for the owner's own transactions (guardrails, pause, agent key, vault creation)
  | "TY_NOT_OWNER"
  | "TY_VAULT_EXISTS"
  | "TY_BAD_OWNER_SIGNATURE"
  | "TY_BAD_NAME_LEN"
  | "TY_NAME_TOO_LONG"
  | "TY_NOT_OWNER_WALLET"
  | "TY_CONTACTS_BAD_LEN"
  // raised by the SDK for the names of recipients
  | "TY_CONTACT_NAME"
  | "TY_CONTACTS_CORRUPT"
  | "TY_UNKNOWN_RECIPIENT"
  | "TY_RECIPIENT_MAX_PER_TX"
  | "TY_AMBIGUOUS_RECIPIENT"
  // every agent transaction pays its fees out of the vault's private STRK
  | "TY_FEE_NOT_PAID"
  // a vault upgrades only to the registry's vault class
  | "TY_VAULT_CLASS_NOT_ALLOWED"
  | "TY_NO_FEE_STRK"
  // raised by the SDK when deriving the vault's keys from the owner's signature
  | "TY_BAD_KEY_SIGNATURE"
  | "TY_KEY_DERIVATION_FAILED"
  | "TY_NONDETERMINISTIC_SIGNATURE"
  | "TY_KEYS_NOT_DERIVABLE"
  // raised by the agent's command when its configuration does not match the chain
  | "TY_WRONG_CHAIN"
  | "TY_WRONG_REGISTRY"
  | "TY_PROVER_UNVERIFIED"
  // raised by the agent's command before a swap or stake it could not get screened
  | "TY_SCREENING_UNAVAILABLE"
  // raised by the trading rules, inside the proof
  | "TY_NOT_A_TRADE"
  | "TY_TRADING_ONLY"
  | "TY_TOKEN_NOT_TRADABLE"
  | "TY_POSITION_TOO_LARGE"
  | "TY_MAX_EXPOSURE"
  | "TY_MAX_POSITIONS"
  | "TY_AVERAGING_DOWN"
  | "TY_DAILY_LOSS_CAP"
  | "TY_LOSS_STREAK_PAUSE"
  | "TY_REENTRY_COOLDOWN"
  | "TY_DRAWDOWN_STOP"
  | "TY_LATE_ENTRY"
  | "TY_LOW_LIQUIDITY"
  | "TY_STOP_HIT"
  | "TY_TRADE_EXPIRED"
  | "TY_TRADING_UNAVAILABLE";

const EXPLANATIONS: Record<TyphoonErrorCode, string> = {
  TY_NOT_A_TRADE: "under the trading rules every protocol use must be a buy or a sale against USDC, with nothing else sent out of the vault in the same transaction",
  TY_TRADING_ONLY: "your human allows this agent to trade only: no payment, withdrawal or bridge transfer",
  TY_TOKEN_NOT_TRADABLE: "your human does not allow the agent to buy this token (or Typhoon has no market for it)",
  TY_POSITION_TOO_LARGE: "this buy would make the position larger than your human's position size",
  TY_MAX_EXPOSURE: "this buy would put more of the trading bank into positions than your human allows",
  TY_MAX_POSITIONS: "the agent already holds as many positions as your human allows",
  TY_AVERAGING_DOWN: "your human does not allow adding to this position (it is losing, or no adds at all)",
  TY_DAILY_LOSS_CAP:
    "today's losses reached your human's daily cap: no more buys today without their approval (sales are always allowed)",
  TY_LOSS_STREAK_PAUSE: "after a streak of losing sales, buying is paused for a while (or needs your human's approval)",
  TY_REENTRY_COOLDOWN: "this token was just sold at a loss: buying it again waits its cooldown (or your human's approval)",
  TY_DRAWDOWN_STOP:
    "the trading bank fell too far below its high: no more buys until your human restarts trading (sales are always allowed)",
  TY_LATE_ENTRY: "this token's price rose too fast in the last hour to buy it now",
  TY_LOW_LIQUIDITY: "this token's pool is shallower than your human allows (or Typhoon cannot measure it)",
  TY_STOP_HIT: "a position hit its stop: the agent must sell it before doing anything else",
  TY_TRADE_EXPIRED: "the trade was not settled within five minutes of its proof; prove it again",
  TY_TRADING_UNAVAILABLE: "Typhoon's trading rules are not available on this registry yet",
  TY_AGENT_EXPIRED: "the owner's authorization for this agent has expired",
  TY_TOKEN_NOT_ALLOWED: "the owner does not allow the agent to send this token",
  TY_TOKEN_NOT_PRICED:
    "this token has no limit of its own and Typhoon cannot price it in USDC, so the limits for all tokens cannot cover it; the owner can add a limit for this token",
  TY_PRICE_STALE: "the token's USDC price is out of date right now; try again in a few minutes",
  TY_USDC_MAX_PER_TX: "the payment's USDC value is above the owner's limit per payment for all tokens",
  TY_USDC_MAX_PER_WINDOW: "the payment would exceed the owner's USDC limit for all tokens in the current period",
  TY_RECIPIENT_NOT_ALLOWED: "the owner does not allow the agent to pay this recipient",
  TY_WITHDRAW_NOT_ALLOWED: "the owner does not allow the agent to withdraw to public addresses",
  TY_MAX_PER_TX_EXCEEDED: "the amount is above the owner's per-transaction limit",
  TY_MAX_PER_WINDOW_EXCEEDED: "the amount would exceed the owner's limit for the current window",
  TY_RATE_LIMIT_EXCEEDED: "the agent already made the maximum number of transactions this window",
  TY_AMOUNT_OVERFLOW: "amount overflow",
  TY_PROTOCOL_NOT_ALLOWED: "the owner does not allow the agent to use this DeFi protocol",
  TY_INTERACTION_MALFORMED:
    "a protocol use needs a non-zero amount and a non-zero minimum to receive (for a bridge out, Circle's fee cap below the amount)",
  TY_MIN_OUT_TOO_LOW:
    "the least this swap, stake or loan accepts back is worth over 5% less than what it puts in, at Typhoon's reference prices (which can lag a fast market); accept less slippage or try again later",
  TY_BAD_PRICE_CONFIG: "Typhoon cannot price this token right now (its price settings no longer match the token); the operator has to fix them",
  TY_NOT_RESERVED: "the note spent is not reserved for this bridge transfer (it was spent, or the transfer differs from the one reserved)",
  TY_SHADOW_ACCOUNT_MISMATCH: "the shadow account funded is not this vault's own for that app and number",
  TY_SHADOW_NOT_ENABLED: "Typhoon does not allow shadow accounts on this contract",
  TY_SERVICE_MAX_PER_PURCHASE: "this purchase costs more than the most your human allows per purchase for this service",
  TY_SERVICE_WRONG_CHAIN: "a service wallet is paid on Base only",
  TY_APPROVAL_REQUIRED:
    "this purchase needs your human's approval: send them the approval link and wait until they approve (or it is above what they approved, or the approval expired)",
  TY_EVM_RECIPIENT_TOO_WIDE: "the destination is not an EVM address (20 bytes)",
  TY_APPROVAL_EXISTS: "an approval is already saved at this place; open the approval link again",
  TY_APPROVAL_MALFORMED: "the approval is incomplete",
  TY_APPROVAL_USED: "this approval was already used for another purchase",
  TY_BAD_INTERACTION_OUTPUT: "the DeFi protocol did not pay back the declared token; nothing happened",
  TY_OUTPUT_BELOW_MINIMUM: "the DeFi protocol would pay back less than the minimum accepted (price moved); nothing happened",
  TY_GUARDRAILS_UNSET: "the owner has not set any guardrails yet; the agent cannot act",
  TY_GUARDRAILS_CORRUPT: "the stored guardrails do not match this vault's key",
  TY_GUARDRAILS_MALFORMED: "the stored guardrails are malformed",
  TY_GUARDRAILS_BAD_LEN: "the stored guardrails have the wrong length",
  TY_GUARDRAILS_BAD_VERSION: "unsupported guardrails version",
  TY_STATE_MALFORMED: "the vault's spend record is malformed",
  TY_SLOT_USED: "another agent transaction settled first; retry",
  TY_SLOT_GAP: "the spend-record index skips a slot",
  TY_IDENTITY_MISMATCH: "the transaction is not proven for this vault",
  TY_NOT_A_VAULT: "the address is not a Typhoon vault",
  TY_DERIVE_ONLY_IN_PROOF:
    "the guardrails derive only runs inside a proof (a fee-less virtual transaction); it was executed in a fee-paying one",
  TY_AGENTS_PAUSED:
    "Typhoon's operator has stopped all agent payments for now (an emergency stop); the owner can still move their funds",
  TY_ACTION_FORBIDDEN: "this kind of action is reserved to the owner",
  TY_PAYMENT_MISMATCH: "the declared payment or interaction does not match the transaction",
  TY_STATE_UPDATE_MISSING: "the transaction does not declare its payment",
  TY_STATE_UPDATE_DUPLICATE: "the transaction declares its payment twice",
  TY_STATE_UPDATE_MALFORMED: "the payment declaration is malformed",
  TY_WRONG_USER: "the transaction is not for this vault",
  TY_WRONG_POOL: "the transaction does not target the configured STRK20 pool",
  TY_WRONG_SELECTOR: "the transaction is not a STRK20 compile_actions call",
  TY_EXPECTED_ONE_CALL: "expected exactly one STRK20 call",
  TY_BAD_CALLDATA: "malformed STRK20 calldata",
  TY_VIEWING_KEY_MISMATCH: "the viewing key does not belong to this vault",
  TY_PAUSED: "the owner has paused the agent",
  TY_NO_AGENT: "the owner has removed the agent",
  TY_NOT_OWNER: "this address is not a vault of this registry",
  TY_VAULT_EXISTS: "this owner key already has a vault",
  TY_BAD_OWNER_SIGNATURE: "not signed by the vault's owner key (or signed for another action, vault or nonce)",
  TY_BAD_NAME_LEN: "the encrypted agent name has the wrong length",
  TY_NAME_TOO_LONG: "the agent's name is too long",
  TY_NOT_OWNER_WALLET: "a vault linked to a wallet must be created from that wallet",
  TY_CONTACTS_BAD_LEN: "too many recipient names",
  TY_CONTACT_NAME: "a recipient's name is empty, too long, repeated, or names an address the agent may not pay",
  TY_CONTACTS_CORRUPT: "the recipient names do not decrypt with this viewing key",
  TY_UNKNOWN_RECIPIENT: "no allowed recipient has this name",
  TY_RECIPIENT_MAX_PER_TX: "the payment is worth more than the limit your human set for this recipient",
  TY_AMBIGUOUS_RECIPIENT: "more than one allowed recipient matches this name",
  TY_FEE_NOT_PAID: "the transaction does not pay its fees (Typhoon's and the pool's) out of the vault's private STRK",
  TY_VAULT_CLASS_NOT_ALLOWED: "a vault can only be upgraded to Typhoon's current vault code",
  TY_NO_FEE_STRK: "the vault's private STRK does not cover this transaction's fees: ask your human to add STRK to the vault",
  TY_BAD_KEY_SIGNATURE:
    "the wallet's signature of the vault-keys message is unusable: the owner's own STARK-key signature could not be identified in it",
  TY_KEY_DERIVATION_FAILED: "could not derive a key in range from the signature",
  TY_NONDETERMINISTIC_SIGNATURE:
    "this wallet signed the same message differently twice, so the vault's keys could not be re-derived later; use a wallet with deterministic signatures",
  TY_KEYS_NOT_DERIVABLE:
    "this wallet's signature does not reproduce the vault's viewing key (a different wallet or chain, a wallet with non-deterministic signatures, or a vault created with random keys)",
  TY_WRONG_CHAIN: "the Starknet node serves another chain than the configured one",
  TY_WRONG_REGISTRY: "the vault does not belong to the configured Typhoon registry and STRK20 pool",
  TY_PROVER_UNVERIFIED: "the local prover is not the one this skill was built with (its SHA-256 differs)",
  TY_SCREENING_UNAVAILABLE:
    "a swap or stake pays back into the vault through the registry, which the STRK20 pool screens: Typhoon's paymaster proves it with the screening it needs, and this one does not (or set TYPHOON_SCREENING_URL, a STRK20 proof interceptor, or TYPHOON_PROVER_URL, a hosted STRK20 prover)",
};

export class TyphoonError extends Error {
  readonly code: TyphoonErrorCode;

  constructor(code: TyphoonErrorCode, detail?: string) {
    super(`${code}: ${EXPLANATIONS[code]}${detail ? ` (${detail})` : ""}`);
    this.code = code;
    this.name = "TyphoonError";
  }
}

const CODES = new Set(Object.keys(EXPLANATIONS));

/** Finds a Typhoon revert reason in an error from the prover or the node (plain or hex-encoded). */
export function typhoonErrorFrom(error: unknown): TyphoonError | undefined {
  if (error instanceof TyphoonError) return error;
  const text = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
  for (const match of text.matchAll(/TY_[A-Z_]+/g)) if (CODES.has(match[0])) return new TyphoonError(match[0] as TyphoonErrorCode);
  for (const match of text.matchAll(/0x[0-9a-fA-F]{6,62}/g)) {
    const hex = match[0].slice(2);
    const bytes = hex.length % 2 ? `0${hex}` : hex;
    const decoded = bytes.replace(/../g, (b) => String.fromCharCode(parseInt(b, 16)));
    if (CODES.has(decoded)) return new TyphoonError(decoded as TyphoonErrorCode);
  }
  return undefined;
}

function check(condition: boolean, detail: string): asserts condition {
  if (!condition) throw new TyphoonError("TY_GUARDRAILS_MALFORMED", detail);
}

/** The invariants the derive enforces when it decodes the guardrails; checked before encrypting. */
export function assertWellFormed(policy: Guardrails): void {
  check(policy.windowBlocks > 0n && policy.windowBlocks <= U64_MAX, "windowBlocks");
  check(policy.expiryBlock >= 0n && policy.expiryBlock <= U64_MAX, "expiryBlock");
  check(policy.maxTxsPerWindow >= 0 && BigInt(policy.maxTxsPerWindow) <= U32_MAX, "maxTxsPerWindow");
  check(policy.tokenRules.length <= MAX_TOKEN_RULES, `at most ${MAX_TOKEN_RULES} token rules`);
  const usdcPerTx = policy.usdcMaxPerTx ?? 0n;
  const usdcPerWindow = policy.usdcMaxPerWindow ?? 0n;
  check(usdcPerTx >= 0n && usdcPerTx <= U128_MAX && usdcPerWindow >= 0n && usdcPerWindow <= U128_MAX, "usdc limits");
  check((usdcPerTx === 0n) === (usdcPerWindow === 0n), "usdc limits: both set or both unset");
  check(usdcPerTx <= usdcPerWindow, "usdcMaxPerTx above usdcMaxPerWindow");
  check(policy.recipients.length <= MAX_RECIPIENTS, `at most ${MAX_RECIPIENTS} recipients`);
  check(policy.protocols.length <= MAX_PROTOCOLS, `at most ${MAX_PROTOCOLS} protocols`);
  const seen = new Set<bigint>();
  for (const rule of policy.tokenRules) {
    check(rule.token !== 0n, "zero token");
    check(!seen.has(rule.token), "duplicate token rule");
    seen.add(rule.token);
    check(rule.maxPerTx >= 0n && rule.maxPerTx <= U128_MAX, "maxPerTx");
    check(rule.maxPerWindow >= 0n && rule.maxPerWindow <= U128_MAX, "maxPerWindow");
    check(rule.maxPerTx <= rule.maxPerWindow, "maxPerTx above maxPerWindow");
  }
  for (const r of policy.recipients) check(r !== 0n, "zero recipient");
  const limits = policy.recipientMaxUsdcPerTx ?? [];
  check(limits.length === 0 || limits.length === policy.recipients.length, "one limit per recipient");
  for (const l of limits) check(l >= 0n && l <= U128_MAX, "recipient limit");
  for (const p of policy.protocols) check(p !== 0n, "zero protocol");
  const services = policy.realWorld ?? [];
  check(services.length <= MAX_SERVICES, `at most ${MAX_SERVICES} real-world services`);
  const kinds = new Set<number>();
  const wallets = new Set<bigint>();
  for (const sv of services) {
    check(Number.isInteger(sv.kind) && sv.kind > 0 && BigInt(sv.kind) <= U32_MAX, "service kind");
    check(sv.wallet > 0n && sv.wallet < EVM_ADDRESS_BOUND, "service wallet");
    check(sv.maxUsdcPerPurchase > 0n && sv.maxUsdcPerPurchase <= U128_MAX, "service max per purchase");
    check(sv.autoMaxUsdc >= 0n && sv.autoMaxUsdc <= sv.maxUsdcPerPurchase, "service max without approval");
    check(!kinds.has(sv.kind), "service listed twice");
    check(!wallets.has(sv.wallet), "service wallet used twice");
    kinds.add(sv.kind);
    wallets.add(sv.wallet);
  }
}

/** The service whose wallet `mintRecipient` is (`find_service` in guardrails.cairo). */
export function findService(policy: Guardrails, mintRecipient: bigint): RealWorldService | undefined {
  return (policy.realWorld ?? []).find((sv) => sv.wallet === mintRecipient);
}

/**
 * Lays the policy out as version 6 felts, or version 7 with trading rules after the services (see guardrails.cairo): `GUARDRAILS_FIXED_LEN`, two per
 * recipient (its address and its own limit), then the service count and four per service, ready
 * to encrypt.
 */
export function encodeGuardrails(policy: Guardrails): bigint[] {
  assertWellFormed(policy);
  let flags = 0n;
  if (policy.allowWithdraw) flags += FLAG_ALLOW_WITHDRAW;
  if (policy.enforceAllowlist) flags += FLAG_ENFORCE_ALLOWLIST;
  const out = [
    policy.trading ? GUARDRAILS_V7 : GUARDRAILS_VERSION,
    policy.expiryBlock,
    policy.windowBlocks,
    BigInt(policy.maxTxsPerWindow),
    flags,
    BigInt(policy.tokenRules.length),
  ];
  for (let i = 0; i < MAX_TOKEN_RULES; i++) {
    const rule = policy.tokenRules[i];
    out.push(rule?.token ?? 0n, rule?.maxPerTx ?? 0n, rule?.maxPerWindow ?? 0n);
  }
  out.push(BigInt(policy.protocols.length));
  for (let k = 0; k < MAX_PROTOCOLS; k++) out.push(policy.protocols[k] ?? 0n);
  out.push(policy.usdcMaxPerTx ?? 0n, policy.usdcMaxPerWindow ?? 0n);
  out.push(BigInt(policy.recipients.length));
  policy.recipients.forEach((r, j) => out.push(r, policy.recipientMaxUsdcPerTx?.[j] ?? 0n));
  const services = policy.realWorld ?? [];
  out.push(BigInt(services.length));
  for (const sv of services) out.push(BigInt(sv.kind), sv.wallet, sv.maxUsdcPerPurchase, sv.autoMaxUsdc);
  if (policy.trading) out.push(...encodeTradingRules(policy.trading));
  return out;
}

/** `ContractAddress` values are below 2^251 (Cairo's `felt252 -> ContractAddress` conversion). */
const ADDRESS_BOUND = 2n ** 251n;
const RULES_END = 6 + 3 * MAX_TOKEN_RULES; // 18

/** A count, then exactly `count` addresses (or zero padding up to `slots`, for older versions). */
function readList(felts: bigint[], at: number, slots: number, max: number, what: string): bigint[] {
  const n = felts[at];
  check(n <= BigInt(max), `n_${what}s`);
  const out: bigint[] = [];
  for (let j = 0; j < slots; j++) {
    const word = felts[at + 1 + j];
    if (BigInt(j) < n) {
      check(word < ADDRESS_BOUND, what);
      out.push(word);
    } else {
      check(word === 0n, `${what} padding`);
    }
  }
  return out;
}

/**
 * Parses decrypted guardrails, refusing anything `encodeGuardrails` would not produce: the checks
 * of `decode_guardrails` in guardrails.cairo, so the agent never trusts a policy the derive refuses.
 * Version 5 (no services) is still read, as are versions 2 and 3 (fixed length, 8 recipients),
 * for vaults of older registries (version 4 was never deployed).
 */
export function decodeGuardrails(felts: bigint[]): Guardrails {
  const version = felts[0];
  const legacy = version === 2n || version === 3n;
  if (legacy) {
    if (felts.length !== (version === 2n ? GUARDRAILS_V2_LEN : GUARDRAILS_V3_LEN))
      throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
  } else {
    if (felts.length < GUARDRAILS_FIXED_LEN) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
    if (version !== GUARDRAILS_V7 && version !== GUARDRAILS_VERSION && version !== GUARDRAILS_V5)
      throw new TyphoonError("TY_GUARDRAILS_BAD_VERSION");
  }
  const flags = felts[4];
  check(flags <= FLAG_ALLOW_WITHDRAW + FLAG_ENFORCE_ALLOWLIST, "flags");
  const nRules = felts[5];
  check(nRules <= BigInt(MAX_TOKEN_RULES), "n_token_rules");
  const tokenRules: TokenRule[] = [];
  for (let i = 0; i < MAX_TOKEN_RULES; i++) {
    const [token, maxPerTx, maxPerWindow] = felts.slice(6 + 3 * i, 9 + 3 * i);
    if (BigInt(i) < nRules) {
      check(token < ADDRESS_BOUND, "token");
      check(maxPerTx <= U128_MAX && maxPerWindow <= U128_MAX, "token limits");
      tokenRules.push({ token, maxPerTx, maxPerWindow });
    } else {
      check(token === 0n && maxPerTx === 0n && maxPerWindow === 0n, "token rule padding");
    }
  }
  let recipients: bigint[];
  let protocols: bigint[];
  let usdcAt: number | undefined;
  let recipientLimits: bigint[] = [];
  const realWorld: RealWorldService[] = [];
  let trading: TradingRules | undefined;
  if (legacy) {
    // [18] recipients (8 slots), [27] protocols (12 slots), [40..41] limits for all tokens (v3).
    recipients = readList(felts, RULES_END, LEGACY_MAX_RECIPIENTS, LEGACY_MAX_RECIPIENTS, "recipient");
    protocols = readList(felts, RULES_END + 1 + LEGACY_MAX_RECIPIENTS, MAX_PROTOCOLS, MAX_PROTOCOLS, "protocol");
    usdcAt = version === 3n ? GUARDRAILS_V2_LEN : undefined;
  } else {
    // [18] protocols (12 slots), [31..32] limits for all tokens, [33] recipients, exactly listed,
    // each followed by its own limit.
    protocols = readList(felts, RULES_END, MAX_PROTOCOLS, MAX_PROTOCOLS, "protocol");
    usdcAt = RULES_END + 1 + MAX_PROTOCOLS;
    const nRecipients = felts[GUARDRAILS_FIXED_LEN - 1];
    check(nRecipients <= BigInt(MAX_RECIPIENTS), "n_recipients");
    const servicesAt = GUARDRAILS_FIXED_LEN + 2 * Number(nRecipients);
    // Exactly the list (and, in version 6, the services), nothing after it.
    if (version === GUARDRAILS_V5) {
      if (felts.length !== servicesAt) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
    } else {
      if (felts.length <= servicesAt) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
      const nServices = felts[servicesAt];
      check(nServices <= BigInt(MAX_SERVICES), "n_services");
      const tradingAt = servicesAt + 1 + SERVICE_LEN * Number(nServices);
      if (version === GUARDRAILS_V7) {
        // The trading rules, exactly, after the services.
        if (felts.length < tradingAt + RULES_FIXED_LEN) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
        const decoded = decodeTradingRules(felts.slice(tradingAt));
        if (felts.length !== tradingAt + decoded.used) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
        trading = decoded.rules;
      } else if (felts.length !== tradingAt) throw new TyphoonError("TY_GUARDRAILS_BAD_LEN");
      for (let m = 0; m < Number(nServices); m++) {
        const [kind, wallet, max, auto] = felts.slice(servicesAt + 1 + SERVICE_LEN * m, servicesAt + 1 + SERVICE_LEN * (m + 1));
        check(kind <= U32_MAX && max <= U128_MAX && auto <= U128_MAX, "service");
        realWorld.push({ kind: Number(kind), wallet, maxUsdcPerPurchase: max, autoMaxUsdc: auto });
      }
    }
    const pairs = felts.slice(GUARDRAILS_FIXED_LEN, servicesAt);
    recipients = pairs.filter((_, i) => i % 2 === 0);
    const limits = pairs.filter((_, i) => i % 2 === 1);
    for (const r of recipients) check(r < ADDRESS_BOUND, "recipient");
    for (const l of limits) check(l <= U128_MAX, "recipient limit");
    // No address with a limit of its own reads back as none.
    if (limits.some((l) => l !== 0n)) recipientLimits = limits;
  }
  check(felts[1] <= U64_MAX && felts[2] <= U64_MAX && felts[3] <= U32_MAX, "header");
  const policy: Guardrails = {
    expiryBlock: felts[1],
    windowBlocks: felts[2],
    maxTxsPerWindow: Number(felts[3]),
    allowWithdraw: (flags & FLAG_ALLOW_WITHDRAW) !== 0n,
    enforceAllowlist: (flags & FLAG_ENFORCE_ALLOWLIST) !== 0n,
    tokenRules,
    recipients,
    ...(recipientLimits.length ? { recipientMaxUsdcPerTx: recipientLimits } : {}),
    protocols,
    // Present only when set (both 0 = no limits for all tokens).
    ...(usdcAt !== undefined && (felts[usdcAt] !== 0n || felts[usdcAt + 1] !== 0n)
      ? { usdcMaxPerTx: felts[usdcAt], usdcMaxPerWindow: felts[usdcAt + 1] }
      : {}),
    ...(realWorld.length ? { realWorld } : {}),
    ...(trading ? { trading } : {}),
  };
  assertWellFormed(policy);
  return policy;
}

/** Parses a decrypted spend record (`decode_state` in guardrails.cairo); zero tokens mark unused entries. */
export function decodeSpendState(felts: bigint[]): SpendState {
  const malformed = (detail: string) => new TyphoonError("TY_STATE_MALFORMED", detail);
  // A version 2 record (10 felts, no USDC total) is still read; while trading rules are in force,
  // the trading record follows the spend state (trading.ts, `decodeAgentRecord`).
  if (felts.length > STATE_LEN) felts = felts.slice(0, STATE_LEN);
  if (felts.length !== STATE_LEN && felts.length !== STATE_V2_LEN) throw malformed("length");
  const spent: TokenAmount[] = [];
  for (let i = 0; i < MAX_TOKEN_RULES; i++) {
    const token = felts[2 + 2 * i];
    const amount = felts[3 + 2 * i];
    if (token !== 0n) {
      if (token >= ADDRESS_BOUND || amount > U128_MAX) throw malformed("entry");
      spent.push({ token, amount });
    } else if (amount !== 0n) {
      throw malformed("padding");
    }
  }
  if (felts[0] > U64_MAX || felts[1] > U32_MAX) throw malformed("header");
  const usdcSpent = felts.length === STATE_LEN ? felts[STATE_V2_LEN] : 0n;
  if (usdcSpent > U128_MAX) throw malformed("usdc spent");
  return { lastBlock: felts[0], txCount: Number(felts[1]), spent, ...(usdcSpent !== 0n ? { usdcSpent } : {}) };
}
