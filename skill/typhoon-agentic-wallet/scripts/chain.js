// Read-only views of the Typhoon registry and vault. Nothing secret is ever sent: inputs are
// public addresses and slot ids, and whatever is encrypted is decrypted locally (./limits.ts).
import { hash, num } from "starknet";
import { ONE_X128, TyphoonError, sharePriceX128, usdcValue } from "./guardrails.js";
const big = (x) => BigInt(num.toHex(x));
/** Seconds a kept price must still be good for, or the agent refreshes it before proving. */
const PRICE_MARGIN_SECONDS = 300n;
/** The oldest market the trading rules accept (`MAX_MARKET_AGE` in trading.cairo). */
const MAX_MARKET_AGE = 300n;
/** The shares whose `convert_to_assets` prices a vault share, and how deep one refresh goes (the registry's `SHARE_PROBE`, `MAX_SHARE_DEPTH`). */
const SHARE_PROBE = 10n ** 18n;
const MAX_SHARE_DEPTH = 3;
const U128_MASK = (1n << 128n) - 1n;
export class TyphoonReader {
    provider;
    registry;
    constructor(provider, registry) {
        this.provider = provider;
        this.registry = registry;
    }
    async call(contract, entrypoint, calldata = [], block) {
        const result = await this.provider.callContract({ contractAddress: num.toHex(contract), entrypoint, calldata: calldata.map((x) => num.toHex(x)) }, block);
        return result.map(big);
    }
    /** The vault created under `ownerPublicKey` (0 = none; one vault per owner key). */
    async getVault(ownerPublicKey, block) {
        return (await this.call(this.registry, "get_vault", [ownerPublicKey], block))[0];
    }
    /**
     * The owner's vaults, in index order: vault `v`'s owner key is derived from the connect
     * signature (`ownerKeyFromSeed(forVault(seed, v))`), so the owner finds them by asking for each
     * key in turn until one has none. Nothing on-chain links them.
     */
    async getVaultsOf(ownerPublicKeys, block, max = 64) {
        const vaults = [];
        for (let v = 0; v < max; v++) {
            const vault = await this.getVault(ownerPublicKeys(v), block);
            if (vault === 0n)
                break;
            vaults.push(vault);
        }
        return vaults;
    }
    /** `vault`'s agent name, encrypted under its owner key (`decryptAgentName`). */
    async getEncryptedName(vault, block) {
        const [len, ...words] = await this.call(vault, "get_name", [], block);
        return words.slice(0, Number(len));
    }
    /** The owner public key `vault` was created under (0 = not a vault of this registry). */
    async getVaultOwner(vault, block) {
        return (await this.call(this.registry, "get_vault_owner", [vault], block))[0];
    }
    /** How many times `vault`'s guardrails were set (0 = never). */
    async getGuardrailsVersion(vault, block) {
        return (await this.call(this.registry, "get_guardrails_version", [vault], block))[0];
    }
    /** `vault`'s encrypted guardrails. */
    async getEncryptedGuardrails(vault, block) {
        const [ephemeralPubkey, salt, commitment, len, ...rest] = await this.call(this.registry, "get_guardrails", [vault], block);
        return { ephemeralPubkey, salt, commitment, ciphertext: rest.slice(0, Number(len)) };
    }
    /** The recipient names saved with the vault's guardrails, encrypted (`decryptContacts` in ./contacts.ts). */
    async getContacts(vault, block) {
        const [len, ...rest] = await this.call(this.registry, "get_contacts", [vault], block);
        return rest.slice(0, Number(len));
    }
    /** The owner's approval of a real-world purchase stored at `slot`, or undefined when there is none. */
    async getPurchaseApproval(slot, block) {
        const [maxUsdc, expiresAt, intentHash, signatureR, signatureS] = await this.call(this.registry, "get_purchase_approval", [slot], block);
        if (signatureR === 0n)
            return undefined;
        const [used] = await this.call(this.registry, "is_approval_used", [slot], block);
        return { maxUsdc, expiresAt, intentHash, signatureR, signatureS, used: used !== 0n };
    }
    /** The index of the first approval for a service wallet that may still be used. */
    async getApprovalFloor(floorKey, block) {
        return (await this.call(this.registry, "get_approval_floor", [floorKey], block))[0];
    }
    async isSlotWritten(slotId, block) {
        return (await this.call(this.registry, "is_slot_written", [slotId], block))[0] !== 0n;
    }
    /** Whether STRK20's `pool` has recorded `nullifier` (its note is spent), at `block`. */
    async isNullifierSpent(pool, nullifier, block) {
        return (await this.call(pool, "nullifier_exists", [nullifier], block))[0] !== 0n;
    }
    async getStateSlot(slotId, block) {
        const [id, salt, len, ...rest] = await this.call(this.registry, "get_state_slot", [slotId], block);
        return { slotId: id, salt, encState: rest.slice(0, Number(len)) };
    }
    /**
     * What the trade of the record in `slotId` really brought (its settle writes it): the next
     * transaction's derive books that trade at it, and so does the agent's view of its record.
     */
    async getTradeFill(slotId, block) {
        return (await this.call(this.registry, "get_trade_fill", [slotId], block))[0];
    }
    /**
     * The call a vault's note is reserved for (`reservationHash`), 0 when none: written by a bridge
     * out's first transaction, read by the vault when the agent spends the note.
     */
    async getReservation(noteId, block) {
        return (await this.call(this.registry, "get_reservation", [noteId], block))[0];
    }
    /**
     * How the registry prices tokens without a rule (zeros = none): Ekubo's Oracle extension, the
     * token the "all tokens" limits are written in (USDC) and its decimals, and the oldest kept
     * price it accepts, in seconds.
     */
    /** Whether vaults may fund shadow accounts on `anonymizer`. */
    async getShadowAnonymizer(anonymizer, block) {
        const [enabled] = await this.call(this.registry, "is_shadow_anonymizer", [anonymizer], block);
        return { enabled: enabled !== 0n };
    }
    async getPriceOracle(block) {
        const [oracle, usdc, usdcDecimals, maxPriceAge] = await this.call(this.registry, "get_price_oracle", [], block);
        return { oracle, usdc, usdcDecimals: Number(usdcDecimals), maxPriceAge };
    }
    /**
     * How the registry prices `token`: Ekubo's average price over the last `twapPeriod` seconds, or,
     * for an ERC-4626 vault share (a Vesu vToken, Endur's xSTRK), through its `underlying` asset
     * (both 0 = unpriced).
     */
    async getPriceFeed(token, block) {
        const [twapPeriod, underlying = 0n] = await this.call(this.registry, "get_price_feed", [token], block);
        return { twapPeriod, underlying };
    }
    /** The Ekubo average price the registry kept for `token` (`refresh_price`), and whether it is of the current epoch. */
    async getKeptPrice(token, block) {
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
    async priceOf(token, block) {
        const [settings, header] = await Promise.all([this.getPriceOracle(block), this.provider.getBlockWithTxHashes(block)]);
        if (settings.oracle === 0n)
            throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
        return this.priceAt(big(token), block, settings, BigInt(header.timestamp), MAX_SHARE_DEPTH);
    }
    async priceAt(token, block, settings, now, depth) {
        if (token === settings.usdc)
            return { priceX128: ONE_X128, needsRefresh: false };
        const [feed, kept] = await Promise.all([this.getPriceFeed(token, block), this.getKeptPrice(token, block)]);
        if (feed.twapPeriod === 0n && feed.underlying === 0n)
            throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
        // A margin for the refresh and the proof: a kept price about to expire is refreshed too.
        if (kept.usable && kept.updatedAt + settings.maxPriceAge >= now + PRICE_MARGIN_SECONDS) {
            return { priceX128: kept.priceX128, needsRefresh: false };
        }
        if (feed.underlying !== 0n) {
            // A vault share: its asset's price now, times what the vault says a share is worth.
            if (depth === 0)
                throw new TyphoonError("TY_BAD_PRICE_CONFIG", num.toHex(token));
            const asset = await this.priceAt(feed.underlying, block, settings, now, depth - 1);
            const [[assetOf], [low, high]] = await Promise.all([
                this.call(token, "asset", [], block),
                this.call(token, "convert_to_assets", [SHARE_PROBE & U128_MASK, SHARE_PROBE >> 128n], block),
            ]);
            if (assetOf !== feed.underlying)
                throw new TyphoonError("TY_BAD_PRICE_CONFIG", num.toHex(token));
            const priceX128 = sharePriceX128(asset.priceX128, low + (high << 128n), SHARE_PROBE);
            if (priceX128 === 0n)
                throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
            return { priceX128, needsRefresh: true };
        }
        // Option<u64>: [0, time] = Some, [1] = None (no Ekubo oracle pools for the pair).
        const [variant, first] = await this.call(settings.oracle, "get_earliest_observation_time", [token, settings.usdc], block);
        if (variant !== 0n)
            throw new TyphoonError("TY_TOKEN_NOT_PRICED", num.toHex(token));
        if (first + feed.twapPeriod > now)
            throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
        const [low, high] = await this.call(settings.oracle, "get_price_x128_over_last", [token, settings.usdc, feed.twapPeriod], block);
        const priceX128 = low + (high << 128n);
        if (priceX128 === 0n)
            throw new TyphoonError("TY_PRICE_STALE", num.toHex(token));
        return { priceX128, needsRefresh: true };
    }
    /**
     * The USDC value (6 decimals, rounded up) of `amount` of `token` as the guardrails derive prices
     * it at `block` (the proving block), at `priceOf`'s price; `needsRefresh` as there.
     */
    /** What `refresh_market` kept for `token` (the trading rules' marks), at `block`. */
    async getMarket(token, block) {
        const w = await this.call(this.registry, "get_market", [token], block);
        const u = (i) => w[i] + (w[i + 1] << 128n);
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
    /**
     * `token`'s market as the trading rules read it at `block` (the proving block): `needsRefresh`
     * when the derive would refuse it (`TY_PRICE_STALE`): never kept, kept before a new price feed,
     * older than the max price age (at most 5 minutes), or, with `since` (the agent's last
     * transaction), kept before the hour the proof is in while a complete hour since needs its average.
     */
    async marketOf(token, block, since = 0n) {
        const [settings, market, [epoch], header] = await Promise.all([
            this.getPriceOracle(block),
            this.getMarket(token, block),
            this.call(this.registry, "get_price_epoch", [], block),
            this.provider.getBlockWithTxHashes(block),
        ]);
        const now = BigInt(header.timestamp);
        const maxAge = settings.maxPriceAge < MAX_MARKET_AGE ? settings.maxPriceAge : MAX_MARKET_AGE;
        const stale = market.markX128 === 0n ||
            market.epoch !== epoch ||
            market.updatedAt + maxAge < now ||
            // The complete hours since the last transaction: kept up to the refresh's hour.
            (since !== 0n && (since + 3599n) / 3600n < now / 3600n && market.updatedAt / 3600n < now / 3600n);
        return { ...market, needsRefresh: stale, now, usdc: settings.usdc, usdcDecimals: settings.usdcDecimals };
    }
    /** When the owner last saved the vault's guardrails (block timestamp): the cool-off counts from it. */
    async getGuardrailsSavedAt(vault, block) {
        return (await this.call(this.registry, "get_guardrails_saved_at", [vault], block))[0];
    }
    async usdcValueOf(token, amount, block) {
        const [settings, price] = await Promise.all([this.getPriceOracle(block), this.priceOf(token, block)]);
        return { value: usdcValue(amount, price.priceX128, settings.usdcDecimals), needsRefresh: price.needsRefresh };
    }
    /** Whether the registry's admin has stopped every agent payment (`are_agents_paused`). */
    async areAgentsPaused(block) {
        return (await this.call(this.registry, "are_agents_paused", [], block))[0] !== 0n;
    }
    /**
     * The registry upgrade its admin has announced, if any: the new class, and the block timestamp
     * (seconds) from which it may be installed. Owners who do not trust it have until then to pause
     * their vault or move their funds, which never needs the registry.
     */
    async getPendingUpgrade(block) {
        const [classHash, readyAt] = await this.call(this.registry, "get_pending_upgrade", [], block);
        return classHash === 0n ? undefined : { classHash, readyAt };
    }
    /** Seconds between an announced registry upgrade and the earliest moment it may be installed. */
    async getUpgradeDelay(block) {
        return (await this.call(this.registry, "get_upgrade_delay", [], block))[0];
    }
    async getVaultInfo(vault, block) {
        const one = async (entrypoint) => (await this.call(vault, entrypoint, [], block))[0];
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
function isContractNotFound(error) {
    const e = error;
    return e?.code === 20 || e?.baseError?.code === 20 || /contract not found/i.test(String(e?.message ?? ""));
}
/**
 * The block `address` was deployed in: the first block at which it has a class, by binary search
 * over historical `getClassHashAt` reads (~log2(range) calls, ~25 on Sepolia from genesis).
 * Undefined if it is not deployed at `toBlock` (default: latest). Only a definite
 * CONTRACT_NOT_FOUND counts as "not deployed yet"; any other error is thrown, so a flaky node can
 * never move the answer to a later block (which would hide events from `getAgentKeyHistory`).
 */
export async function findDeploymentBlock(provider, address, opts = {}) {
    const contract = num.toHex(address);
    const deployedAt = async (block) => {
        try {
            await provider.getClassHashAt(contract, block); // a JS number is a block number
            return true;
        }
        catch (error) {
            if (isContractNotFound(error))
                return false;
            throw error;
        }
    };
    let hi = opts.toBlock ?? (await provider.getBlockNumber());
    if (!(await deployedAt(hi)))
        return undefined;
    let lo = opts.fromBlock ?? 0;
    if (lo >= hi || (await deployedAt(lo)))
        return Math.min(lo, hi);
    // Invariant: not deployed at lo, deployed at hi.
    while (hi - lo > 1) {
        const mid = lo + Math.floor((hi - lo) / 2);
        if (await deployedAt(mid))
            hi = mid;
        else
            lo = mid;
    }
    return hi;
}
/**
 * Every agent public key the vault has accepted through `set_agent` (the creation key is not an
 * event). Used to pick a never-used index when rotating signature-derived agent keys.
 */
export async function getAgentKeyHistory(provider, vault, opts = {}) {
    const keys = [];
    let continuationToken;
    do {
        const page = await provider.getEvents({
            address: num.toHex(vault),
            keys: [[AGENT_SET_KEY]],
            from_block: { block_number: opts.fromBlock ?? 0 },
            to_block: "latest",
            chunk_size: opts.chunkSize ?? 1000,
            ...(continuationToken ? { continuation_token: continuationToken } : {}),
        });
        for (const e of page.events)
            if (e.data.length > 0)
                keys.push(big(e.data[0]));
        continuationToken = page.continuation_token;
    } while (continuationToken);
    return keys;
}
/** STRK20 `get_public_key(user)`: the viewing key registered for `user` in the pool (0 = not registered). */
export async function getPoolPublicKey(provider, pool, user, block) {
    const result = await provider.callContract({ contractAddress: num.toHex(pool), entrypoint: "get_public_key", calldata: [num.toHex(user)] }, block);
    return big(result[0]);
}
/**
 * The STRK20 pool's fee per `apply_actions` (`get_fee_amount`), in STRK base units (fri). The pool
 * takes it from the settle transaction's sender with `transfer_from`, so that sender approves it.
 */
export async function getPoolFee(provider, pool, block) {
    const result = await provider.callContract({ contractAddress: num.toHex(pool), entrypoint: "get_fee_amount", calldata: [] }, block);
    return big(result[0]);
}
/**
 * What every agent transaction pays (`get_agent_fee`), privately, out of the vault's notes of
 * `token` (STRK): `amount` to `treasury` (Typhoon's fee). The paymaster pays the gas and the pool's
 * fee. All zero only for a registry from before the fee (it has no `get_agent_fee`): any other
 * failure is thrown, never read as "no fee", or the agent would build a transaction without it that
 * the vault refuses (`TY_FEE_NOT_PAID`). A bigint `block` is a block number (starknet.js would read
 * it as a block hash).
 */
export async function getAgentFee(provider, registry, block) {
    const at = typeof block === "bigint" ? Number(block) : block;
    try {
        const [token, amount, treasury] = await provider.callContract({ contractAddress: num.toHex(registry), entrypoint: "get_agent_fee", calldata: [] }, at);
        return { token: big(token), amount: big(amount), treasury: big(treasury) };
    }
    catch (error) {
        if (ENTRYPOINT_MISSING.test(String(error?.message ?? error)))
            return { token: 0n, amount: 0n, treasury: 0n };
        throw error;
    }
}
/** A node's answer for a view the contract does not have. */
const ENTRYPOINT_MISSING = /entry ?point[^\n]*(does not exist|not found)|ENTRYPOINT_NOT_FOUND/i;
/** STRK20's `OpenNoteScreeningPolicy`, by variant index. */
export const SCREENING_POLICIES = ["Required", "Exempt", "Delegated"];
/**
 * The pool's screening policy for open-note deposits by `depositor` (`Required` unless the pool's
 * security admin set another). A contract interaction's output is deposited by the registry: under
 * `Required`, its settle needs a screening attestation for the registry's address.
 */
export async function getOpenNoteScreeningPolicy(provider, pool, depositor, block) {
    const result = await provider.callContract({ contractAddress: num.toHex(pool), entrypoint: "get_open_note_screening_policy", calldata: [num.toHex(depositor)] }, block);
    const policy = SCREENING_POLICIES[Number(big(result[0]))];
    if (!policy)
        throw new Error(`unknown open-note screening policy ${result[0]}`);
    return policy;
}
/**
 * The STRK20 pool's screening refusals a contract interaction's settle can meet, plainly, and
 * whether retrying can help.
 */
const POOL_SCREENING_REFUSALS = {
    SCREENING_REQUIRED: {
        reason: "the protocol's payout into the vault needs a screening attestation and the transaction had none (it is proven by Typhoon's paymaster unless TYPHOON_SCREENING_URL or TYPHOON_PROVER_URL is set)",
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
export function poolScreeningRefusalFrom(error) {
    const text = error instanceof Error ? `${error.message} ${String(error.cause ?? "")}` : String(error);
    const decoded = [...text.matchAll(/0x[0-9a-fA-F]{6,62}/g)].map(([m]) => {
        const hex = m.slice(2).length % 2 ? `0${m.slice(2)}` : m.slice(2);
        return hex.replace(/../g, (b) => String.fromCharCode(parseInt(b, 16)));
    });
    for (const word of [...text.split(/[^A-Z_]+/), ...decoded]) {
        const refusal = POOL_SCREENING_REFUSALS[word];
        if (refusal)
            return { code: word, ...refusal };
    }
    return undefined;
}
export const serializeEncryptedGuardrails = (e) => [
    e.ephemeralPubkey,
    e.salt,
    e.commitment,
    BigInt(e.ciphertext.length),
    ...e.ciphertext,
];
