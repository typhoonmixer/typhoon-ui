// Read-only views of the Typhoon registry and vault. Nothing secret is ever sent: inputs are
// public addresses and slot ids, and whatever is encrypted is decrypted locally (./limits.ts).

import { type BigNumberish, type BlockIdentifier, type RpcProvider, hash, num } from "starknet";
import { ONE_X128, TyphoonError, sharePriceX128, usdcValue } from "./guardrails.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));

export interface EncryptedGuardrails {
  ephemeralPubkey: bigint;
  salt: bigint;
  commitment: bigint;
  ciphertext: bigint[];
}

/** One slot of a vault's spend record, as `TyphoonRegistry.get_state_slot` returns it. */
export interface StateSlot {
  slotId: bigint;
  /** 0 = never written. */
  salt: bigint;
  /** The encrypted record (`STATE_LEN` felts; empty if never written). */
  encState: bigint[];
}

/** An owner's approval of a real-world purchase, as the registry stores it. */
export interface StoredApproval {
  /** The most the purchase may cost, in USDC base units. */
  maxUsdc: bigint;
  /** Unix seconds after which it no longer counts. */
  expiresAt: bigint;
  /** The purchase approved (`intentHash` in ./approvals.ts). */
  intentHash: bigint;
  signatureR: bigint;
  signatureS: bigint;
  /** A purchase spent it. */
  used: boolean;
}

export interface VaultInfo {
  /** The vault's owner public key (no wallet address is recorded). */
  owner: bigint;
  registry: bigint;
  pool: bigint;
  viewingPublicKey: bigint;
  agentPublicKey: bigint;
  paused: boolean;
  /** The nonce the owner key's next vault action signs (`ownerActionHash`). */
  ownerNonce: bigint;
  /** The owner's wallet for a linked vault; 0 for a private vault (no wallet recorded). */
  ownerAddress: bigint;
}

/** Seconds a kept price must still be good for, or the agent refreshes it before proving. */
const PRICE_MARGIN_SECONDS = 300n;
/** The shares whose `convert_to_assets` prices a vault share, and how deep one refresh goes (the registry's `SHARE_PROBE`, `MAX_SHARE_DEPTH`). */
const SHARE_PROBE = 10n ** 18n;
const MAX_SHARE_DEPTH = 3;
const U128_MASK = (1n << 128n) - 1n;

/** A token's market as `refresh_market` kept it (`MarketSnapshot` in interfaces.cairo). */
export interface MarketSnapshot {
  markX128: bigint;
  hourAgoX128: bigint;
  lowX128: bigint;
  highX128: bigint;
  hours: number;
  depthUsd: bigint;
  hasDepth: boolean;
  updatedAt: bigint;
  epoch: bigint;
}

export class TyphoonReader {
  readonly provider: RpcProvider;
  readonly registry: BigNumberish;

  constructor(provider: RpcProvider, registry: BigNumberish) {
    this.provider = provider;
    this.registry = registry;
  }

  private async call(
    contract: BigNumberish,
    entrypoint: string,
    calldata: BigNumberish[] = [],
    block?: BlockIdentifier,
  ): Promise<bigint[]> {
    const result = await this.provider.callContract(
      { contractAddress: num.toHex(contract), entrypoint, calldata: calldata.map((x) => num.toHex(x)) },
      block,
    );
    return result.map(big);
  }

  /** The vault created under `ownerPublicKey` (0 = none; one vault per owner key). */
  async getVault(ownerPublicKey: BigNumberish, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_vault", [ownerPublicKey], block))[0];
  }

  /**
   * The owner's vaults, in index order: vault `v`'s owner key is derived from the connect
   * signature (`ownerKeyFromSeed(forVault(seed, v))`), so the owner finds them by asking for each
   * key in turn until one has none. Nothing on-chain links them.
   */
  async getVaultsOf(ownerPublicKeys: (v: number) => bigint, block?: BlockIdentifier, max = 64): Promise<bigint[]> {
    const vaults: bigint[] = [];
    for (let v = 0; v < max; v++) {
      const vault = await this.getVault(ownerPublicKeys(v), block);
      if (vault === 0n) break;
      vaults.push(vault);
    }
    return vaults;
  }

  /** `vault`'s agent name, encrypted under its owner key (`decryptAgentName`). */
  async getEncryptedName(vault: BigNumberish, block?: BlockIdentifier): Promise<bigint[]> {
    const [len, ...words] = await this.call(vault, "get_name", [], block);
    return words.slice(0, Number(len));
  }

  /** The owner public key `vault` was created under (0 = not a vault of this registry). */
  async getVaultOwner(vault: BigNumberish, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_vault_owner", [vault], block))[0];
  }

  /** How many times `vault`'s guardrails were set (0 = never). */
  async getGuardrailsVersion(vault: BigNumberish, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_guardrails_version", [vault], block))[0];
  }

  /** `vault`'s encrypted guardrails. */
  async getEncryptedGuardrails(vault: BigNumberish, block?: BlockIdentifier): Promise<EncryptedGuardrails> {
    const [ephemeralPubkey, salt, commitment, len, ...rest] = await this.call(
      this.registry,
      "get_guardrails",
      [vault],
      block,
    );
    return { ephemeralPubkey, salt, commitment, ciphertext: rest.slice(0, Number(len)) };
  }

  /**
   * The owner's approval of a real-world purchase stored at `slot` (`approvalSlot` in
   * ./approvals.ts), whether it was used, or undefined when nothing is stored there.
   */
  async getPurchaseApproval(slot: bigint, block?: BlockIdentifier): Promise<StoredApproval | undefined> {
    const [maxUsdc, expiresAt, intentHash, signatureR, signatureS] = await this.call(
      this.registry,
      "get_purchase_approval",
      [slot],
      block,
    );
    if (signatureR === 0n) return undefined;
    const [used] = await this.call(this.registry, "is_approval_used", [slot], block);
    return { maxUsdc, expiresAt, intentHash, signatureR, signatureS, used: used !== 0n };
  }

  /** The index of the first approval for a service wallet that may still be used (`approvalFloorKey`). */
  async getApprovalFloor(floorKey: bigint, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_approval_floor", [floorKey], block))[0];
  }

  /** The recipient names saved with the vault's guardrails, encrypted (`decryptContacts` in ./contacts.ts). */
  async getContacts(vault: BigNumberish, block?: BlockIdentifier): Promise<bigint[]> {
    const [len, ...rest] = await this.call(this.registry, "get_contacts", [vault], block);
    return rest.slice(0, Number(len));
  }

  async isSlotWritten(slotId: bigint, block?: BlockIdentifier): Promise<boolean> {
    return (await this.call(this.registry, "is_slot_written", [slotId], block))[0] !== 0n;
  }

  async getStateSlot(slotId: bigint, block?: BlockIdentifier): Promise<StateSlot> {
    const [id, salt, len, ...rest] = await this.call(this.registry, "get_state_slot", [slotId], block);
    return { slotId: id, salt, encState: rest.slice(0, Number(len)) };
  }

  /**
   * What the trade of the record in `slotId` really brought (its settle writes it): the next
   * transaction's derive books that trade at it, and so does the agent's view of its record.
   */
  async getTradeFill(slotId: bigint, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_trade_fill", [slotId], block))[0];
  }

  /**
   * The call a vault's note is reserved for (`reservationHash`), 0 when none: written by a bridge
   * out's first transaction, read by the vault when the agent spends the note.
   */
  async getReservation(noteId: bigint, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_reservation", [noteId], block))[0];
  }

  /**
   * How the registry prices tokens without a rule (zeros = none): Ekubo's Oracle extension, the
   * token the "all tokens" limits are written in (USDC) and its decimals, and the oldest kept
   * price it accepts, in seconds.
   */
  /** Whether vaults may fund shadow accounts on `anonymizer`. */
  async getShadowAnonymizer(anonymizer: BigNumberish, block?: BlockIdentifier): Promise<{ enabled: boolean }> {
    const [enabled] = await this.call(this.registry, "is_shadow_anonymizer", [anonymizer], block);
    return { enabled: enabled !== 0n };
  }

  /** What `refresh_market` kept for `token` (the trading rules' marks; zeros until refreshed). */
  async getMarket(token: BigNumberish, block?: BlockIdentifier): Promise<MarketSnapshot> {
    const w = await this.call(this.registry, "get_market", [token], block);
    const u = (i: number) => w[i] + (w[i + 1] << 128n);
    return {
      markX128: u(0),
      hourAgoX128: u(2),
      lowX128: u(4),
      highX128: u(6),
      hours: Number(w[8]),
      depthUsd: w[9],
      hasDepth: w[10] !== 0n,
      updatedAt: w[11],
      epoch: w[12],
    };
  }

  /** When the owner last saved the vault's guardrails (block timestamp): the cool-off counts from it. */
  async getGuardrailsSavedAt(vault: BigNumberish, block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_guardrails_saved_at", [vault], block))[0];
  }

  async getPriceOracle(block?: BlockIdentifier): Promise<{ oracle: bigint; usdc: bigint; usdcDecimals: number; maxPriceAge: bigint }> {
    const [oracle, usdc, usdcDecimals, maxPriceAge] = await this.call(this.registry, "get_price_oracle", [], block);
    return { oracle, usdc, usdcDecimals: Number(usdcDecimals), maxPriceAge };
  }

  /**
   * How the registry prices `token`: Ekubo's average price over the last `twapPeriod` seconds, or,
   * for an ERC-4626 vault share (a Vesu vToken, Endur's xSTRK), through its `underlying` asset
   * (both 0 = unpriced).
   */
  async getPriceFeed(token: BigNumberish, block?: BlockIdentifier): Promise<{ twapPeriod: bigint; underlying: bigint }> {
    const [twapPeriod, underlying = 0n] = await this.call(this.registry, "get_price_feed", [token], block);
    return { twapPeriod, underlying };
  }

  /** The Ekubo average price the registry kept for `token` (`refresh_price`), and whether it is of the current epoch. */
  async getKeptPrice(token: BigNumberish, block?: BlockIdentifier): Promise<{ priceX128: bigint; updatedAt: bigint; usable: boolean }> {
    const [[low, high, updatedAt, epoch], [current]] = await Promise.all([
      this.call(this.registry, "get_price", [token], block),
      this.call(this.registry, "get_price_epoch", [], block),
    ]);
    const priceX128 = low + (high << 128n);
    return { priceX128, updatedAt, usable: priceX128 !== 0n && epoch === current };
  }

  /**
   * The price of `token` (USDC base units per base unit, 128.128) as the guardrails derive reads
   * it at `block` (the proving block): one for USDC itself; for another token, the price the
   * registry kept, which must be at most the max price age old at that block's timestamp. When the
   * kept price is missing or about to expire, it is what `refresh_price` would keep now (Ekubo's
   * average over the feed's period, or, for a vault share, `convert_to_assets` at its underlying's
   * price) and `needsRefresh` says the agent must have the registry keep it before proving. Throws
   * `TY_TOKEN_NOT_PRICED` or `TY_PRICE_STALE` as the registry would.
   */
  async priceOf(token: BigNumberish, block: BlockIdentifier): Promise<{ priceX128: bigint; needsRefresh: boolean }> {
    const [settings, header] = await Promise.all([this.getPriceOracle(block), this.provider.getBlockWithTxHashes(block)]);
    if (settings.oracle === 0n) throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
    const now = BigInt((header as { timestamp: number }).timestamp);
    return this.priceAt(big(token), block, settings, now, MAX_SHARE_DEPTH);
  }

  private async priceAt(
    token: bigint,
    block: BlockIdentifier,
    settings: { oracle: bigint; usdc: bigint; maxPriceAge: bigint },
    now: bigint,
    depth: number,
  ): Promise<{ priceX128: bigint; needsRefresh: boolean }> {
    if (token === settings.usdc) return { priceX128: ONE_X128, needsRefresh: false };
    const [feed, kept] = await Promise.all([this.getPriceFeed(token, block), this.getKeptPrice(token, block)]);
    if (feed.twapPeriod === 0n && feed.underlying === 0n) throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
    // A margin for the refresh and the proof: a kept price about to expire is refreshed too.
    if (kept.usable && kept.updatedAt + settings.maxPriceAge >= now + PRICE_MARGIN_SECONDS) {
      return { priceX128: kept.priceX128, needsRefresh: false };
    }
    if (feed.underlying !== 0n) {
      // A vault share: its asset's price now, times what the vault says a share is worth.
      if (depth === 0) throw new TyphoonError("TY_BAD_PRICE_CONFIG", num.toHex(token));
      const asset = await this.priceAt(feed.underlying, block, settings, now, depth - 1);
      const [[assetOf], [low, high]] = await Promise.all([
        this.call(token, "asset", [], block),
        this.call(token, "convert_to_assets", [SHARE_PROBE & U128_MASK, SHARE_PROBE >> 128n], block),
      ]);
      if (assetOf !== feed.underlying) throw new TyphoonError("TY_BAD_PRICE_CONFIG", num.toHex(token));
      const priceX128 = sharePriceX128(asset.priceX128, low + (high << 128n), SHARE_PROBE);
      if (priceX128 === 0n) throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
      return { priceX128, needsRefresh: true };
    }
    // Option<u64>: [0, time] = Some, [1] = None (no Ekubo oracle pools for the pair).
    const [variant, first] = await this.call(settings.oracle, "get_earliest_observation_time", [token, settings.usdc], block);
    if (variant !== 0n) throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
    if (first + feed.twapPeriod > now) throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
    const [low, high] = await this.call(settings.oracle, "get_price_x128_over_last", [token, settings.usdc, feed.twapPeriod], block);
    const priceX128 = low + (high << 128n);
    if (priceX128 === 0n) throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
    return { priceX128, needsRefresh: true };
  }

  /**
   * The USDC value (6 decimals, rounded up) of `amount` of `token` as the guardrails derive prices
   * it at `block` (the proving block), at `priceOf`'s price; `needsRefresh` as there.
   */
  async usdcValueOf(token: BigNumberish, amount: bigint, block: BlockIdentifier): Promise<{ value: bigint; needsRefresh: boolean }> {
    const [settings, price] = await Promise.all([this.getPriceOracle(block), this.priceOf(token, block)]);
    return { value: usdcValue(amount, price.priceX128, settings.usdcDecimals), needsRefresh: price.needsRefresh };
  }

  /** Whether the registry's admin has stopped every agent payment (`are_agents_paused`). */
  async areAgentsPaused(block?: BlockIdentifier): Promise<boolean> {
    return (await this.call(this.registry, "are_agents_paused", [], block))[0] !== 0n;
  }

  /**
   * The registry upgrade its admin has announced, if any: the new class, and the block timestamp
   * (seconds) from which it may be installed. Owners who do not trust it have until then to pause
   * their vault or move their funds, which never needs the registry.
   */
  async getPendingUpgrade(block?: BlockIdentifier): Promise<{ classHash: bigint; readyAt: bigint } | undefined> {
    const [classHash, readyAt] = await this.call(this.registry, "get_pending_upgrade", [], block);
    return classHash === 0n ? undefined : { classHash, readyAt };
  }

  /** Seconds between an announced registry upgrade and the earliest moment it may be installed. */
  async getUpgradeDelay(block?: BlockIdentifier): Promise<bigint> {
    return (await this.call(this.registry, "get_upgrade_delay", [], block))[0];
  }

  async getVaultInfo(vault: BigNumberish, block?: BlockIdentifier): Promise<VaultInfo> {
    const one = async (entrypoint: string) => (await this.call(vault, entrypoint, [], block))[0];
    const [owner, registry, pool, viewingPublicKey, agentPublicKey, paused, ownerNonce, ownerAddress] = await Promise.all([
      one("get_owner_public_key"),
      one("get_registry"),
      one("get_pool"),
      one("get_viewing_public_key"),
      one("get_agent_public_key"),
      one("is_paused"),
      one("get_owner_nonce"),
      one("get_owner_address"),
    ]);
    return { owner, registry, pool, viewingPublicKey, agentPublicKey, paused: paused !== 0n, ownerNonce, ownerAddress };
  }
}

/** `TyphoonVault::AgentSet` event key. */
const AGENT_SET_KEY = num.toHex(hash.getSelectorFromName("AgentSet"));

/** RPC error 20 (CONTRACT_NOT_FOUND), whichever starknet.js copy or channel threw it. */
function isContractNotFound(error: unknown): boolean {
  const e = error as { code?: unknown; baseError?: { code?: unknown }; message?: unknown } | undefined;
  return e?.code === 20 || e?.baseError?.code === 20 || /contract not found/i.test(String(e?.message ?? ""));
}

/**
 * The block `address` was deployed in: the first block at which it has a class, by binary search
 * over historical `getClassHashAt` reads (~log2(range) calls, ~25 on Sepolia from genesis).
 * Undefined if it is not deployed at `toBlock` (default: latest). Only a definite
 * CONTRACT_NOT_FOUND counts as "not deployed yet"; any other error is thrown, so a flaky node can
 * never move the answer to a later block (which would hide events from `getAgentKeyHistory`).
 */
export async function findDeploymentBlock(
  provider: RpcProvider,
  address: BigNumberish,
  opts: { fromBlock?: number; toBlock?: number } = {},
): Promise<number | undefined> {
  const contract = num.toHex(address);
  const deployedAt = async (block: number): Promise<boolean> => {
    try {
      await provider.getClassHashAt(contract, block); // a JS number is a block number
      return true;
    } catch (error) {
      if (isContractNotFound(error)) return false;
      throw error;
    }
  };
  let hi = opts.toBlock ?? (await provider.getBlockNumber());
  if (!(await deployedAt(hi))) return undefined;
  let lo = opts.fromBlock ?? 0;
  if (lo >= hi || (await deployedAt(lo))) return Math.min(lo, hi);
  // Invariant: not deployed at lo, deployed at hi.
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (await deployedAt(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

export interface AgentKeyHistoryOptions {
  /**
   * Block to start scanning from. Defaults to 0; pass the vault's creation block
   * (`findDeploymentBlock`): public RPCs page through every block of the range.
   */
  fromBlock?: number;
  chunkSize?: number;
}

/**
 * Every agent public key the vault has accepted through `set_agent` (the creation key is not an
 * event). Used to pick a never-used index when rotating signature-derived agent keys.
 */
export async function getAgentKeyHistory(
  provider: RpcProvider,
  vault: BigNumberish,
  opts: AgentKeyHistoryOptions = {},
): Promise<bigint[]> {
  const keys: bigint[] = [];
  let continuationToken: string | undefined;
  do {
    const page = await provider.getEvents({
      address: num.toHex(vault),
      keys: [[AGENT_SET_KEY]],
      from_block: { block_number: opts.fromBlock ?? 0 },
      to_block: "latest",
      chunk_size: opts.chunkSize ?? 1000,
      ...(continuationToken ? { continuation_token: continuationToken } : {}),
    } as never);
    for (const e of page.events) if (e.data.length > 0) keys.push(big(e.data[0]));
    continuationToken = page.continuation_token;
  } while (continuationToken);
  return keys;
}

/** STRK20 `get_public_key(user)`: the viewing key registered for `user` in the pool (0 = not registered). */
export async function getPoolPublicKey(
  provider: RpcProvider,
  pool: BigNumberish,
  user: BigNumberish,
  block?: BlockIdentifier,
): Promise<bigint> {
  const result = await provider.callContract(
    { contractAddress: num.toHex(pool), entrypoint: "get_public_key", calldata: [num.toHex(user)] },
    block,
  );
  return big(result[0]);
}

/** What every agent transaction pays, privately, out of the vault's STRK (`get_agent_fee`). */
export interface AgentFee {
  /** STRK. */
  token: bigint;
  /** Typhoon's fee, to `treasury`. */
  amount: bigint;
  treasury: bigint;
}

/**
 * Typhoon's fee on every agent transaction (`get_agent_fee`); the paymaster pays the gas and the
 * pool's fee. All zero only for a registry from before the fee (it has no `get_agent_fee`): any
 * other failure is thrown, never read as "no fee", or the agent would build a transaction without
 * it that the vault refuses (`TY_FEE_NOT_PAID`). A bigint `block` is a block number (starknet.js
 * would read it as a block hash).
 */
export async function getAgentFee(provider: RpcProvider, registry: BigNumberish, block?: BlockIdentifier): Promise<AgentFee> {
  const at = typeof block === "bigint" ? Number(block) : block;
  try {
    const r = await provider.callContract(
      { contractAddress: num.toHex(registry), entrypoint: "get_agent_fee", calldata: [] },
      at,
    );
    return { token: big(r[0]), amount: big(r[1]), treasury: big(r[2]) };
  } catch (error) {
    if (ENTRYPOINT_MISSING.test(String((error as Error)?.message ?? error))) return { token: 0n, amount: 0n, treasury: 0n };
    throw error;
  }
}

/**
 * Whether Typhoon's fee for the vault of `ownerPublicKey` was paid (`pay_creation_fee`), which
 * `create_vault` needs while the fee is not zero. False on a registry from before it.
 */
export async function isCreationFeePaid(provider: RpcProvider, registry: BigNumberish, ownerPublicKey: BigNumberish): Promise<boolean> {
  try {
    const r = await provider.callContract({
      contractAddress: num.toHex(registry),
      entrypoint: "is_creation_fee_paid",
      calldata: [num.toHex(ownerPublicKey)],
    });
    return big(r[0]) !== 0n;
  } catch (error) {
    if (ENTRYPOINT_MISSING.test(String((error as Error)?.message ?? error))) return false;
    throw error;
  }
}

/** A node's answer for a view the contract does not have. */
const ENTRYPOINT_MISSING = /entry ?point[^\n]*(does not exist|not found)|ENTRYPOINT_NOT_FOUND/i;

/**
 * The STRK20 pool's fee per `apply_actions` (`get_fee_amount`), in STRK base units (fri). The pool
 * takes it from the transaction's sender, Typhoon's paymaster, which pays it.
 */
export async function getPoolFee(provider: RpcProvider, pool: BigNumberish, block?: BlockIdentifier): Promise<bigint> {
  const result = await provider.callContract(
    { contractAddress: num.toHex(pool), entrypoint: "get_fee_amount", calldata: [] },
    block,
  );
  return big(result[0]);
}

/** STRK20's `OpenNoteScreeningPolicy`, by variant index. */
export const SCREENING_POLICIES = ["Required", "Exempt", "Delegated"] as const;
export type ScreeningPolicy = (typeof SCREENING_POLICIES)[number];

/**
 * The pool's screening policy for open-note deposits by `depositor` (`Required` unless the pool's
 * security admin set another). A contract interaction's output is deposited by the registry: under
 * `Required`, its settle needs a screening attestation for the registry's address.
 */
export async function getOpenNoteScreeningPolicy(
  provider: RpcProvider,
  pool: BigNumberish,
  depositor: BigNumberish,
  block?: BlockIdentifier,
): Promise<ScreeningPolicy> {
  const result = await provider.callContract(
    { contractAddress: num.toHex(pool), entrypoint: "get_open_note_screening_policy", calldata: [num.toHex(depositor)] },
    block,
  );
  const policy = SCREENING_POLICIES[Number(big(result[0]))];
  if (!policy) throw new Error(`unknown open-note screening policy ${result[0]}`);
  return policy;
}

/**
 * The STRK20 pool's screening refusals a contract interaction's settle can meet, plainly, and
 * whether retrying can help.
 */
const POOL_SCREENING_REFUSALS: Record<string, { reason: string; final: boolean }> = {
  SCREENING_REQUIRED: {
    reason:
      "the protocol's payout into the vault needs a screening attestation and the transaction had none (it is proven by Typhoon's paymaster unless TYPHOON_SCREENING_URL or TYPHOON_PROVER_URL is set)",
    final: true,
  },
  SCREENING_EXPIRED: { reason: "the screening attestation expired before the transaction settled; retry", final: false },
  SCREENING_FUTURE_DATED: { reason: "the screening attestation is dated in the future (a clock is off); retry", final: false },
  SCREENING_INVALID_SIGNATURE: {
    reason: "the screening attestation is not signed by the pool's screener (the screening service's credentials are not the pool's)",
    final: true,
  },
  UNEXPECTED_SCREENING: { reason: "the transaction carried a screening attestation the pool did not ask for", final: true },
  MULTIPLE_SCREENING_SUBJECTS: { reason: "the transaction would need two screening attestations; the pool takes one", final: true },
  UNDEPOSITED_OPEN_NOTES: { reason: "the protocol paid nothing into the vault's open note", final: true },
};

/** A pool screening refusal in an error from the node (its revert reason, plain or hex-encoded). */
export function poolScreeningRefusalFrom(error: unknown): { code: string; reason: string; final: boolean } | undefined {
  const text = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
  const decoded = [...text.matchAll(/0x[0-9a-fA-F]{6,62}/g)].map(([m]) => {
    const hex = m.slice(2).length % 2 ? `0${m.slice(2)}` : m.slice(2);
    return hex.replace(/../g, (b) => String.fromCharCode(parseInt(b, 16)));
  });
  for (const word of [...text.split(/[^A-Z_]+/), ...decoded]) {
    const refusal = POOL_SCREENING_REFUSALS[word];
    if (refusal) return { code: word, ...refusal };
  }
  return undefined;
}

export const serializeEncryptedGuardrails = (e: EncryptedGuardrails): bigint[] => [
  e.ephemeralPubkey,
  e.salt,
  e.commitment,
  BigInt(e.ciphertext.length),
  ...e.ciphertext,
];
