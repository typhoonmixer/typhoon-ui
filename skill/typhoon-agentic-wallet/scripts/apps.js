// Apps the agent uses from the vault's shadow accounts (./shadow.ts): Troves, Opus, SuperVega and
// ArcX. None has a STRK20 adapter; their STRK20 integration is StarkWare's Shadow Accounts, which
// their own apps use for private mode. Each builder here reads the app's contracts on-chain and
// returns an `AppPlan`: the calls the vault's shadow account for that app makes, what the account
// must hold before them (the command moves any shortfall there first, under the guardrails), and
// which tokens come back into the vault's notes afterwards.
//
// OFFMARKET (Polymarket) needs nothing here: its STRK20 contracts are the Privacy Bridge's
// (./protocols.ts, `bridge-out` and `bridge-in` to and from Polygon).
//
// What stays in the shadow account: positions (vault shares, troves, options, points tokens) and
// what a call did not use. They are the vault's: the account is only the vault's (./shadow.ts),
// and the next command, or `shadow-call --collect`, brings tokens back.
//
// Checked on Starknet mainnet on 2026-12-06, from each app's contracts (their ABIs and views) and
// the calls each app's own web app makes, and by simulating the calls built here from an account
// holding the tokens (no funds moved): see docs/ARCHITECTURE.md, "Apps through shadow accounts".
import { num } from "starknet";
import { U128_MAX } from "./constants.js";
import { shadowCall } from "./shadow.js";
const big = (x) => BigInt(num.toHex(x));
const hex = (x) => num.toHex(x);
const u256 = (x) => [x & U128_MAX, x >> 128n];
const fromU256 = (felts, i) => felts[i] + ((felts[i + 1] ?? 0n) << 128n);
export const APP_IDS = ["troves", "opus", "supervega", "arcx"];
async function read(p, to, entrypoint, calldata = []) {
    return (await p.callContract({ contractAddress: hex(to), entrypoint, calldata: calldata.map(hex) })).map(big);
}
/** The names of a contract's functions, from its ABI on-chain. */
async function functionNames(p, address) {
    const cls = await p.getClassAt(hex(address));
    const abi = (typeof cls.abi === "string" ? JSON.parse(cls.abi) : cls.abi);
    const names = new Set();
    for (const entry of abi ?? []) {
        if (entry.type === "function")
            names.add(entry.name);
        if (entry.type === "interface")
            for (const item of entry.items ?? [])
                if (item.type === "function")
                    names.add(item.name);
    }
    return names;
}
const balanceOf = async (p, token, owner) => fromU256(await read(p, token, "balance_of", [owner]), 0);
const approve = (token, spender, amount) => shadowCall(token, "approve", [spender, ...u256(amount)]);
const positive = (x, what) => {
    if (x <= 0n)
        throw new Error(`${what} must be positive`);
    return x;
};
// ---------------------------------------------------------------------------------------------
// Troves (troves.fi): yield vaults. Four kinds, told apart by their ABI:
//   meta      Starknet Vault Kit vaults ("Boosted", "Evergreen", "Hyper"): ERC-4626 deposit;
//             withdrawals are requested (`request_redeem`, an NFT of the request) and claimed
//             once the vault has handled the request's epoch (`claim_redeem`).
//   erc4626   plain ERC-4626 vaults ("Vesu Fusion"): deposit, redeem.
//   ekubo-cl  Ekubo concentrated-liquidity vaults: two tokens in, two tokens out. A deposit
//             takes what matches the position's ratio and refunds the rest to the depositor.
//   yolo      "YOLO" vaults: a base token in; out, what is left of it and the second token.
export const TROVES_API = "https://app.troves.fi/api/strategies";
/** The vaults Troves lists (its public API; nothing about the vault is sent), retired ones left out. */
export async function trovesStrategies(fetchFn = fetch) {
    const response = await fetchFn(TROVES_API, { headers: { accept: "application/json" } });
    if (!response.ok)
        throw new Error(`Troves' list of vaults is unavailable (HTTP ${response.status})`);
    const body = (await response.json());
    const out = [];
    for (const raw of body.strategies ?? []) {
        const s = raw;
        const vault = s.contract?.find((c) => c.name === "Vault")?.address;
        if (!s.id || !vault || s.isRetired)
            continue;
        out.push({
            id: s.id,
            name: s.name ?? s.id,
            vault: BigInt(vault),
            tokens: (s.depositToken ?? []).filter((t) => t.address).map((t) => ({ symbol: t.symbol ?? "?", address: BigInt(t.address) })),
            apy: typeof s.apy === "number" ? s.apy : undefined,
            tvlUsd: typeof s.tvlUsd === "number" ? s.tvlUsd : undefined,
            deprecated: !!s.isDeprecated,
        });
    }
    return out;
}
/** A Troves vault's kind and tokens, from its contract. */
export async function trovesVault(p, vault) {
    const names = await functionNames(p, vault);
    if (names.has("request_redeem") && names.has("claim_redeem") && names.has("redeem_request")) {
        const [[asset], [redeemRequest]] = await Promise.all([read(p, vault, "asset"), read(p, vault, "redeem_request")]);
        return { vault, kind: "meta", tokens: [asset], redeemRequest };
    }
    if (names.has("get_position_key") && names.has("get_settings") && names.has("withdraw")) {
        // ClSettings: positions contract, bounds (lower and upper i129: 4 felts), then the pool key's token0, token1.
        const s = await read(p, vault, "get_settings");
        return { vault, kind: "ekubo-cl", tokens: [s[5], s[6]] };
    }
    if (names.has("get_user_info") && names.has("execute_swap") && names.has("redeem")) {
        // YoloSettings: base_token, second_token, ...
        const s = await read(p, vault, "get_settings");
        return { vault, kind: "yolo", tokens: [s[0], s[1]] };
    }
    if (names.has("redeem") && names.has("asset") && names.has("deposit") && names.has("convert_to_assets")) {
        const [asset] = await read(p, vault, "asset");
        return { vault, kind: "erc4626", tokens: [asset] };
    }
    throw new Error(`${hex(vault)} is not a Troves vault (no meta, ERC-4626, Ekubo CL or YOLO vault interface)`);
}
/**
 * A deposit into a Troves vault, the shares to the shadow account. `amounts` follow the vault's
 * tokens; for an Ekubo CL vault, a missing amount is the one that matches the other at the
 * position's current ratio, plus 1% (the vault refunds what it does not use).
 */
export async function trovesDeposit(p, account, v, amounts) {
    const calls = [];
    const needs = [];
    if (v.kind === "ekubo-cl") {
        let [a0, a1] = amounts;
        if (a0 === undefined && a1 === undefined)
            throw new Error("give --amount0, --amount1 or both");
        if (a0 === undefined || a1 === undefined) {
            const supply = fromU256(await read(p, v.vault, "total_supply"), 0);
            const position = await read(p, v.vault, "convert_to_assets", u256(supply));
            const [total0, total1] = [fromU256(position, 2), fromU256(position, 4)];
            if (a0 === undefined) {
                if (total1 === 0n)
                    throw new Error("the vault's position holds only its first token now: deposit --amount0");
                a0 = (positive(a1, "--amount1") * total0 * 101n) / (total1 * 100n);
            }
            else {
                if (total0 === 0n)
                    throw new Error("the vault's position holds only its second token now: deposit --amount1");
                a1 = (positive(a0, "--amount0") * total1 * 101n) / (total0 * 100n);
            }
        }
        if (a0 < 0n || a1 < 0n || (a0 === 0n && a1 === 0n))
            throw new Error("nothing to deposit");
        [a0, a1].forEach((amount, i) => {
            if (amount > 0n) {
                calls.push(approve(v.tokens[i], v.vault, amount));
                needs.push({ token: v.tokens[i], amount: amount });
            }
        });
        calls.push(shadowCall(v.vault, "deposit", [...u256(a0), ...u256(a1), account]));
    }
    else {
        const amount = positive(amounts[0] ?? 0n, "--amount");
        calls.push(approve(v.tokens[0], v.vault, amount), shadowCall(v.vault, "deposit", [...u256(amount), account]));
        needs.push({ token: v.tokens[0], amount });
    }
    return { app: "troves", needs, calls, collect: [], details: { vault: v.vault, kind: v.kind, deposit: needs } };
}
/**
 * Withdraws from a Troves vault (`shares`, default all the shadow account's). The tokens it pays
 * come back into the vault's notes, except a meta vault's: it takes a request, and `trovesClaim`
 * brings the tokens back once the vault has handled it.
 */
export async function trovesWithdraw(p, account, v, shares) {
    const held = await balanceOf(p, v.vault, account);
    const amount = shares ?? held;
    if (amount <= 0n)
        throw new Error("the shadow account holds no shares of this vault");
    if (amount > held)
        throw new Error(`the shadow account holds ${held} shares of this vault, fewer than ${amount}`);
    const base = { app: "troves", needs: [], details: { vault: v.vault, kind: v.kind, shares: amount } };
    if (v.kind === "meta") {
        return { ...base, calls: [shadowCall(v.vault, "request_redeem", [...u256(amount), account, account])], collect: [] };
    }
    const expected = await trovesValue(p, account, v, amount, held);
    const calls = v.kind === "erc4626"
        ? [shadowCall(v.vault, "redeem", [...u256(amount), account, account])]
        : v.kind === "ekubo-cl"
            ? [shadowCall(v.vault, "withdraw", [...u256(amount), account])]
            : [shadowCall(v.vault, "redeem", [...u256(amount), account])];
    // Only tokens it pays something of come back: an empty open note would revert the transaction.
    const collect = expected.filter((e) => e.amount > 0n).map((e) => ({ token: e.token, policy: { type: "diff" } }));
    return { ...base, calls, collect, details: { ...base.details, expected } };
}
/** What `shares` of a Troves vault are worth now, per token (a meta vault's: what a request would be for). */
async function trovesValue(p, account, v, shares, held) {
    if (shares === 0n)
        return v.tokens.map((token) => ({ token, amount: 0n }));
    if (v.kind === "meta" || v.kind === "erc4626") {
        return [{ token: v.tokens[0], amount: fromU256(await read(p, v.vault, "convert_to_assets", u256(shares)), 0) }];
    }
    if (v.kind === "ekubo-cl") {
        const position = await read(p, v.vault, "convert_to_assets", u256(shares));
        return [
            { token: v.tokens[0], amount: fromU256(position, 2) },
            { token: v.tokens[1], amount: fromU256(position, 4) },
        ];
    }
    // UserYoloInfo: shares, claimable_second_tokens, base_token_balance, ..., second_token_balance (u256 each),
    // the part of it these shares are.
    const info = await read(p, v.vault, "get_user_info", [account]);
    const part = (x) => (held === 0n ? 0n : (x * shares) / held);
    return [
        { token: v.tokens[0], amount: part(fromU256(info, 4)) },
        { token: v.tokens[1], amount: part(fromU256(info, 2) + fromU256(info, 12)) },
    ];
}
/** The shadow account's position in a Troves vault: its shares, what they are worth, and its withdrawal requests. */
export async function trovesPosition(p, account, v) {
    const shares = await balanceOf(p, v.vault, account);
    const [value, requests] = await Promise.all([trovesValue(p, account, v, shares, shares), trovesRequests(p, account, v)]);
    return { vault: v.vault, kind: v.kind, tokens: v.tokens, shares, value, requests };
}
/** A meta vault's withdrawal requests held by the shadow account. */
export async function trovesRequests(p, account, v) {
    if (v.kind !== "meta" || !v.redeemRequest)
        return [];
    const nft = v.redeemRequest;
    const [count, handled] = await Promise.all([balanceOf(p, nft, account), read(p, v.vault, "handled_epoch_len").then((r) => fromU256(r, 0))]);
    const out = [];
    for (let i = 0n; i < count && i < 100n; i++) {
        const id = fromU256(await read(p, nft, "token_of_owner_by_index", [account, ...u256(i)]), 0);
        const [info, due] = await Promise.all([read(p, nft, "id_to_info", u256(id)), read(p, v.vault, "due_assets_from_id", u256(id))]);
        const epoch = fromU256(info, 0);
        out.push({ id, epoch, nominal: fromU256(info, 2), due: fromU256(due, 0), claimable: epoch < handled });
    }
    return out;
}
/** Claims a meta vault's handled withdrawal requests (`ids`, default all claimable); the tokens come back into the vault's notes. */
export async function trovesClaim(p, account, v, ids) {
    if (v.kind !== "meta")
        throw new Error("only a Troves meta vault has withdrawal requests to claim (the others pay at withdraw)");
    const requests = await trovesRequests(p, account, v);
    const chosen = ids ? requests.filter((r) => ids.includes(r.id)) : requests.filter((r) => r.claimable);
    if (ids && chosen.length !== ids.length)
        throw new Error("the shadow account does not hold every request given");
    if (chosen.length === 0)
        throw new Error("no withdrawal request is claimable yet");
    const notReady = chosen.find((r) => !r.claimable);
    if (notReady)
        throw new Error(`request ${notReady.id} is not claimable yet (the vault has not handled its epoch)`);
    const due = chosen.reduce((sum, r) => sum + r.due, 0n);
    return {
        app: "troves",
        needs: [],
        calls: chosen.map((r) => shadowCall(v.vault, "claim_redeem", u256(r.id))),
        collect: due > 0n ? [{ token: v.tokens[0], policy: { type: "diff" } }] : [],
        details: { vault: v.vault, claimed: chosen.map((r) => r.id), due },
    };
}
// ---------------------------------------------------------------------------------------------
// Opus (opus.money): troves that borrow CASH against collateral. The Abbot opens, closes, deposits,
// withdraws, forges (borrows) and melts (repays); each collateral goes through its Gate, which the
// owner approves; CASH is the Shrine's token. Amounts of CASH are in Wad (18 decimals).
export const OPUS = {
    abbot: 0x04d0bb0a4c40012384e7c419e6eb3c637b28e8363fb66958b60d90505b9c072fn,
    /** The Shrine, whose token is CASH. */
    shrine: 0x0498edfaf50ca5855666a700c25dd629d577eb9afccdf3b5977aec79aee55adan,
    sentinel: 0x06428ec3221f369792df13e7d59580902f1bfabd56a81d30224f4f282ba380cdn,
};
/** Above this forge fee (Wad: 3%), a borrow needs the largest fee accepted given explicitly. */
export const OPUS_FORGE_FEE_CEILING = 3n * 10n ** 16n;
/**
 * The largest forge fee a borrow accepts (Wad): `given`, or the Shrine's fee now plus 0.25 points
 * (the fee moves with CASH's price), refused above 3% unless given.
 */
export async function opusMaxForgeFee(p, given) {
    if (given !== undefined)
        return given;
    const [fee] = await read(p, OPUS.shrine, "get_forge_fee_pct");
    if (fee > OPUS_FORGE_FEE_CEILING) {
        throw new Error(`Opus's forge fee is ${fee} (Wad, 1e18 = 100%) now, above 3%: give --max-forge-fee to accept it`);
    }
    return fee + 25n * 10n ** 14n;
}
/** The Gate a collateral goes through, refused if Opus does not take it. */
export async function opusGate(p, token) {
    const [[gate], [live]] = await Promise.all([read(p, OPUS.sentinel, "get_gate_address", [token]), read(p, OPUS.sentinel, "get_gate_live", [token])]);
    if (gate === 0n)
        throw new Error(`Opus takes no collateral ${hex(token)}`);
    if (live === 0n)
        throw new Error(`Opus's gate for ${hex(token)} is closed`);
    return gate;
}
/** The shadow account's troves. */
export async function opusTroves(p, account) {
    const [ids, yangs] = await Promise.all([read(p, OPUS.abbot, "get_user_trove_ids", [account]), read(p, OPUS.sentinel, "get_yang_addresses")]);
    const collaterals = yangs.slice(1, 1 + Number(yangs[0]));
    return Promise.all(ids.slice(1, 1 + Number(ids[0])).map(async (id) => {
        const [health, balances] = await Promise.all([
            read(p, OPUS.shrine, "get_trove_health", [id]),
            Promise.all(collaterals.map(async (token) => ({ token, amount: (await read(p, OPUS.abbot, "get_trove_asset_balance", [id, token]))[0] }))),
        ]);
        return { id, threshold: health[0], ltv: health[1], value: health[2], debt: health[3], deposits: balances.filter((b) => b.amount > 0n) };
    }));
}
async function ownTrove(p, account, trove) {
    const ids = await read(p, OPUS.abbot, "get_user_trove_ids", [account]);
    if (!ids.slice(1, 1 + Number(ids[0])).includes(trove))
        throw new Error(`trove ${trove} is not the shadow account's`);
}
const u128 = (x, what) => {
    if (x <= 0n || x > U128_MAX)
        throw new Error(`${what} must be positive and fit in 128 bits`);
    return x;
};
const cashBack = (amount) => (amount > 0n ? [{ token: OPUS.shrine, policy: { type: "diff" } }] : []);
/**
 * Opens a trove with `amount` of `token` as collateral, borrowing `borrow` CASH into the vault's
 * notes (Opus opens no trove without debt).
 */
export async function opusOpen(p, _account, params) {
    const amount = u128(params.amount, "--amount");
    const borrow = u128(params.borrow, "--borrow (Opus opens no trove without debt)");
    const [gate, maxForgeFee] = await Promise.all([opusGate(p, params.token), opusMaxForgeFee(p, params.maxForgeFee)]);
    return {
        app: "opus",
        needs: [{ token: params.token, amount }],
        calls: [
            approve(params.token, gate, amount),
            shadowCall(OPUS.abbot, "open_trove", [1n, params.token, amount, borrow, maxForgeFee]),
        ],
        collect: cashBack(borrow),
        details: { collateral: params.token, amount, borrow, maxForgeFee },
    };
}
/** Adds collateral to one of the shadow account's troves. */
export async function opusDeposit(p, account, params) {
    const amount = u128(params.amount, "--amount");
    const [gate] = await Promise.all([opusGate(p, params.token), ownTrove(p, account, params.trove)]);
    return {
        app: "opus",
        needs: [{ token: params.token, amount }],
        calls: [approve(params.token, gate, amount), shadowCall(OPUS.abbot, "deposit", [params.trove, params.token, amount])],
        collect: [],
        details: { trove: params.trove, collateral: params.token, amount },
    };
}
/** Takes collateral out of one of the shadow account's troves, into the vault's notes. */
export async function opusWithdraw(p, account, params) {
    const amount = u128(params.amount, "--amount");
    await ownTrove(p, account, params.trove);
    return {
        app: "opus",
        needs: [],
        calls: [shadowCall(OPUS.abbot, "withdraw", [params.trove, params.token, amount])],
        collect: [{ token: params.token, policy: { type: "diff" } }],
        details: { trove: params.trove, collateral: params.token, amount },
    };
}
/** Borrows `amount` CASH against one of the shadow account's troves, into the vault's notes. */
export async function opusBorrow(p, account, params) {
    const amount = u128(params.amount, "--amount");
    const [maxForgeFee] = await Promise.all([opusMaxForgeFee(p, params.maxForgeFee), ownTrove(p, account, params.trove)]);
    return {
        app: "opus",
        needs: [],
        calls: [shadowCall(OPUS.abbot, "forge", [params.trove, amount, maxForgeFee])],
        collect: cashBack(amount),
        details: { trove: params.trove, borrow: amount, maxForgeFee },
    };
}
/** Repays `amount` CASH of one of the shadow account's troves (the CASH moved there from the vault first). */
export async function opusRepay(p, account, params) {
    const amount = u128(params.amount, "--amount");
    await ownTrove(p, account, params.trove);
    return {
        app: "opus",
        needs: [{ token: OPUS.shrine, amount }],
        calls: [shadowCall(OPUS.abbot, "melt", [params.trove, amount])],
        collect: [],
        details: { trove: params.trove, repay: amount },
    };
}
/**
 * Closes one of the shadow account's troves: repays its whole debt (its debt now plus 0.1% for
 * the interest until it settles, moved there from the vault first) and brings its collateral back
 * into the vault's notes.
 */
export async function opusClose(p, account, params) {
    const trove = (await opusTroves(p, account)).find((t) => t.id === params.trove);
    if (!trove)
        throw new Error(`trove ${params.trove} is not the shadow account's`);
    const repay = trove.debt === 0n ? 0n : trove.debt + trove.debt / 1000n + 1n;
    return {
        app: "opus",
        needs: repay > 0n ? [{ token: OPUS.shrine, amount: repay }] : [],
        calls: [shadowCall(OPUS.abbot, "close_trove", [params.trove])],
        collect: trove.deposits.map((d) => ({ token: d.token, policy: { type: "diff" } })),
        details: { trove: params.trove, debt: trove.debt, collateral: trove.deposits },
    };
}
// ---------------------------------------------------------------------------------------------
// SuperVega (supervega.xyz): call options on Starknet. Each option manager has one live series at
// a time (`get_active_deployment`): its option token, order book and exerciser, expiry and strike.
// Options are bought from the order book's sell orders, at most at a price, in USDC (the quote);
// one option is one whole underlying unit. Before expiry an option in the money can be exercised
// (the payout, in the quote token, at least `min_payout`; out of the money it reverts with
// INSUFFICIENT_PROCEEDS); after the series is settled, `claim` pays what is left to holders. As in
// SuperVega's own app, a holder buys, exercises and claims; selling is for SuperVega's writers.
/** SuperVega's option managers on Starknet mainnet (its web app's list, retired ones left out). */
export const SUPERVEGA_MANAGERS = [
    ["MonthlyETH", 0x0703d905625d83dab4f9c9bcd20e07aae4a88e562d44e7a9afc275e4365e84dfn],
    ["MonthlySTRK", 0x065a5830105fcd1fa65516c75318a3ef07cf7af3e14459c367cda3c080c81c7an],
    ["MonthlyETHB", 0x00a9b69f1cb5caf5b69bc8c1792de277c15b21d287b91b933c4e0a1ab03a4a37n],
    ["MonthlySTRKB", 0x0010ee44e5fa517d8de72763f0b8a7766681a037aab096a1b294628ab8abac4bn],
    ["BTC48Av2", 0x06da13b947400ef287546cb067ab0fd24478770beb9b603c7cb31f8122b8c9f8n],
    ["BTC48Bv2", 0x04be13bdca4cc4c3bcf14f0d6a0cc77628f2bbd31caa2381e5f6c0b1bde5f4een],
    ["ETH48A", 0x03ffc459ed70c102f711ad0d39b59a08ef61d9de086c3cffc4ae2acbf252abc7n],
    ["ETH48B", 0x00a04d3fcb86006fb7a7b268700440711056f5203b096248e4947e327ca6d51fn],
    ["STRK48A", 0x07bc234bd86f342b91242d3dc1989585c882cdcce26ff5f9f7c9b76a86607986n],
    ["STRK48B", 0x03d37645fcfdea023da81390f9099ab93019d1b8d2d6fa7f6887715e488b4856n],
    ["ZEC48A", 0x0526ee18edf318b5299d07f660e5becae30b697f8cf39fc8b3a0ec9b553a2006n],
    ["ZEC48B", 0x075a45fe9d28549948c49c2f6927edfaf6efe15f570a0511cc12c17db8f695e4n],
    ["MonthlyZEC", 0x00dcf3bcd9af3bb9402224dd5e228c45f7ef3487b54692342298c1473418a094n],
    ["MonthlyWBTC", 0x049e12ef056812cfc9abb935224e2acd5a46543542c602a66fc47148cb3fc920n],
    ["EOYWBTC", 0x01f61caa3adb520103db224d6f1024847cc0edfcf74d1ba6d3ef03cf6466c148n],
    ["EOYETH", 0x06720c60ca9e419aebba8c8b099dde95d5bef16089eed71c727021a5c2a88d88n],
    ["EOYSTRK", 0x06927e5e76014f19109ba49c42b063e5f117307d5abcd1c53b30d4b1503ce75en],
    ["EOYZEC", 0x043244ab878c9a7fcb17e001a660eaa3d42e9094c17043420fa22b4d8423c0ffn],
    ["EOYLIT", 0x057616aa363ae0a91bd49385252e8c1e363b3f208a0dbcd90656e825ea308baan],
    ["EOYMarSTRK", 0x0770d2d80e8bdc41822a11b076ac0153fb6f3dc59e48fe0ebd933684d61433e3n],
    ["EOYJunSTRK", 0x0363e613f7a12c7d4059963dda21861d640b9795de0051964b5a007cf593efd2n],
    ["EOYSepSTRK", 0x0652222bc0a577228a1106a2ee713c0627e3472eb42c71b3a51d2787001ca1e3n],
    ["SOL48A", 0x01540e2eadf707cf272088bd1b9f6c247a2eebc5030e9943e8ee8a683b790c0dn],
    ["SOL48B", 0x00e6319d95f148b99b796003e39dbda59e18feb1546cc3a9c750cbedfd3b8d51n],
    ["WeeklySOL", 0x0019c8e2e2eb56e58392cfccc3fdce27f1cb6593a8ccbf6cdf4f79f7d0413150n],
    ["MonthlySOL", 0x0289df4277346bf20d8c190b30ed8d9432686c594916292ac9e5588940393bbcn],
    ["QuarterlySOL", 0x0559c6471444abf6e280cf33af407dc2f69d77d07ab5a1ea631054be718e7ab3n],
    ["HYPE48A", 0x026ca196e1a027b5c9295a6ff19f105fb5ea65eac8aafa06e648c78338f42e11n],
    ["HYPE48B", 0x030bc236aacb6bedfd7d5f7a4b84302ab0be39daff963a93868602d45f2b7150n],
    ["WeeklyHYPE", 0x05fe8cba7f0ccc662cbc762be97b917ff2e34f3fbdc0d837ce3c2c94e6b2cfd6n],
    ["MonthlyHYPE", 0x026f706ff10e947c1793670d9ab64310add372a6164349c1bab01ab26341d6d1n],
    ["QuarterlyHYPE", 0x013dff43266d8e58ee0c7f261860d9bc543f187628b83e7e9bf1b565f397763en],
].map(([name, address]) => ({ name: name, address: address }));
/** A manager's live series. */
export async function supervegaMarket(p, manager) {
    const d = await read(p, manager, "get_active_deployment");
    const [optionToken, orderBook, exerciser, expiry] = d;
    const strike = fromU256(d, 4);
    if (optionToken === 0n || orderBook === 0n)
        throw new Error(`SuperVega manager ${hex(manager)} has no live series`);
    const [ob, [underlying], [quote], [decimals], minOrder, lowest] = await Promise.all([
        read(p, orderBook, "get_option_token"),
        read(p, optionToken, "get_underlying"),
        read(p, optionToken, "get_quote"),
        read(p, optionToken, "decimals"),
        read(p, orderBook, "get_min_order_size"),
        read(p, orderBook, "get_lowest_sell_price"),
    ]);
    if (ob[0] !== optionToken)
        throw new Error("the series' order book trades another option token");
    return {
        manager,
        name: SUPERVEGA_MANAGERS.find((m) => m.address === manager)?.name,
        optionToken,
        orderBook,
        exerciser,
        expiry,
        strike,
        underlying,
        quote,
        decimals: Number(decimals),
        minOrderSize: fromU256(minOrder, 0),
        lowestSellPrice: fromU256(lowest, 0),
    };
}
/** Every manager's live series (managers that have none, or fail to answer, are left out). */
export async function supervegaMarkets(p) {
    const markets = await Promise.allSettled(SUPERVEGA_MANAGERS.map((m) => supervegaMarket(p, m.address)));
    return markets.flatMap((m) => (m.status === "fulfilled" ? [m.value] : []));
}
/** A price in quote base units as the order book's `Price { abc, w }`: abc·10^w, 3 significant digits, rounded down. */
export function supervegaPrice(price) {
    if (price <= 0n)
        throw new Error("the price must be positive");
    if (price <= 999n)
        return { abc: price, w: 0n };
    for (let w = 1n; w <= 10n; w++) {
        const abc = price / 10n ** w;
        if (abc >= 100n && abc <= 999n)
            return { abc, w };
    }
    return { abc: 999n, w: 10n };
}
/**
 * Buys `amount` base units of a series' options at most at `maxPrice` (quote base units per whole
 * option), with quote moved to the shadow account first; the options stay there. What the order
 * book does not take stays there too.
 */
export async function supervegaBuy(p, _account, params) {
    const m = await supervegaMarket(p, params.manager);
    if (params.now >= m.expiry)
        throw new Error("this series has expired");
    const amount = positive(params.amount, "--amount");
    if (m.minOrderSize > 0n && amount % m.minOrderSize !== 0n) {
        throw new Error(`--amount must be a multiple of ${m.minOrderSize} (the order book's minimum order)`);
    }
    if (m.lowestSellPrice === 0n)
        throw new Error("no option of this series is for sale");
    const price = supervegaPrice(positive(params.maxPrice, "--max-price"));
    const limit = price.abc * 10n ** price.w;
    if (limit < m.lowestSellPrice)
        throw new Error(`the cheapest option of this series costs ${m.lowestSellPrice}, above --max-price`);
    const cost = (limit * amount) / 10n ** BigInt(m.decimals);
    return {
        app: "supervega",
        needs: [{ token: m.quote, amount: cost }],
        calls: [approve(m.quote, m.orderBook, cost), shadowCall(m.orderBook, "buy", [price.abc, price.w, ...u256(amount)])],
        collect: [],
        details: { series: m.name ?? m.manager, optionToken: m.optionToken, amount, maxPrice: limit, maxCost: cost, expiry: m.expiry, strike: m.strike },
    };
}
/** Exercises `amount` of the shadow account's options, at least `minPayout` of the quote token into the vault's notes. */
export async function supervegaExercise(p, account, params) {
    const amount = positive(params.amount, "--amount");
    const [held, [quote], names] = await Promise.all([balanceOf(p, params.option, account), read(p, params.option, "get_quote"), functionNames(p, params.option)]);
    if (held < amount)
        throw new Error(`the shadow account holds ${held} of these options, fewer than ${amount}`);
    // Series from before `min_payout` existed exercise with the amount only (as SuperVega's app does).
    const withMin = names.has("get_rebalance_authority");
    return {
        app: "supervega",
        needs: [],
        calls: [shadowCall(params.option, "exercise", withMin ? [...u256(amount), ...u256(params.minPayout)] : u256(amount))],
        collect: [{ token: quote, policy: { type: "diff" } }],
        details: { optionToken: params.option, amount, minPayout: withMin ? params.minPayout : undefined },
    };
}
/** Claims what a settled series pays the shadow account's options, into the vault's notes. */
export async function supervegaClaim(p, account, params) {
    const [held, [quote], [rebalanced]] = await Promise.all([
        balanceOf(p, params.option, account),
        read(p, params.option, "get_quote"),
        read(p, params.option, "get_rebalanced"),
    ]);
    if (held === 0n)
        throw new Error("the shadow account holds none of these options");
    if (rebalanced === 0n)
        throw new Error("this series is not settled yet: exercise before expiry, or claim once it is settled");
    return {
        app: "supervega",
        needs: [],
        calls: [shadowCall(params.option, "claim", [account])],
        collect: [{ token: quote, policy: { type: "diff" } }],
        details: { optionToken: params.option, options: held },
    };
}
// ---------------------------------------------------------------------------------------------
// ArcX (arcx.trade): a market for points tokens ("CT"), each traded for USDC on ArcX's on-chain
// order book. A price is in steps: one lot (base_lot_size_raw of the CT) costs
// price_steps·quote_lot_size_raw of USDC. A limit order escrows what it pays (USDC to buy, CT to
// sell) until it fills or is cancelled; ArcX's matcher fills crossing orders. A market order
// (`create_market_and_match`) fills now against the resting orders it names; the buyer's fee is
// taken from the CT received, the seller's from the USDC.
export const ARCX = {
    ctOrderbook: 0x0089b3d18e9c0b1616ff334106707434224a00ed84567d0d05b1e25a76b36b02n,
};
const marketOf = (id, m) => ({
    id,
    base: m[1],
    quote: m[2],
    baseLot: fromU256(m, 3),
    quoteLot: fromU256(m, 5),
    minLots: fromU256(m, 7),
    makerFeeBps: m[9],
    takerFeeBps: m[10],
    active: m[11] !== 0n,
});
export async function arcxMarket(p, id) {
    const m = await read(p, ARCX.ctOrderbook, "get_market", [id]);
    if (m[0] !== id || m[1] === 0n)
        throw new Error(`ArcX has no market ${id}`);
    return marketOf(id, m);
}
export async function arcxMarkets(p) {
    const [next] = await read(p, ARCX.ctOrderbook, "get_next_market_id");
    const ids = Array.from({ length: Math.max(0, Number(next) - 1) }, (_, i) => BigInt(i + 1));
    return Promise.all(ids.map((id) => arcxMarket(p, id)));
}
const orderOf = (o) => ({
    id: o[0],
    market: o[1],
    owner: o[2],
    side: o[3] === 0n ? "buy" : "sell",
    priceSteps: fromU256(o, 4),
    initialLots: fromU256(o, 6),
    remainingLots: fromU256(o, 8),
    makerFeeBps: o[10],
    takerFeeBps: o[11],
    status: Number(o[12]),
});
export const arcxOrderIsOpen = (o) => (o.status === 0 || o.status === 3) && o.remainingLots > 0n;
export async function arcxOrder(p, id) {
    const order = orderOf(await read(p, ARCX.ctOrderbook, "get_order", [id]));
    if (order.id !== id)
        throw new Error(`ArcX has no order ${id}`);
    return order;
}
/** The open orders among the `scan` newest (ArcX's order book has no list of open orders). */
export async function arcxOpenOrders(p, scan = 1000) {
    const [next] = await read(p, ARCX.ctOrderbook, "get_next_order_id");
    const first = next - 1n - BigInt(scan) > 0n ? next - BigInt(scan) : 1n;
    const ids = [];
    for (let id = next - 1n; id >= first; id--)
        ids.push(id);
    const orders = [];
    for (let i = 0; i < ids.length; i += 8) {
        orders.push(...(await Promise.all(ids.slice(i, i + 8).map((id) => arcxOrder(p, id)))));
    }
    return orders.filter(arcxOrderIsOpen);
}
/** A limit order, its escrow (USDC to buy, CT to sell) moved to the shadow account first. */
export async function arcxLimitOrder(p, _account, params) {
    const m = await arcxMarket(p, params.market);
    if (!m.active)
        throw new Error(`ArcX market ${m.id} is not open`);
    const lots = positive(params.lots, "--lots");
    const price = positive(params.priceSteps, "--price");
    if (lots < m.minLots)
        throw new Error(`at least ${m.minLots} lots in this market`);
    const [token, escrow] = params.side === "buy" ? [m.quote, lots * price * m.quoteLot] : [m.base, lots * m.baseLot];
    return {
        app: "arcx",
        needs: [{ token, amount: escrow }],
        calls: [
            approve(token, ARCX.ctOrderbook, escrow),
            shadowCall(ARCX.ctOrderbook, "place_limit_order", [m.id, params.side === "buy" ? 0n : 1n, ...u256(price), ...u256(lots)]),
        ],
        collect: [],
        details: { market: m.id, side: params.side, priceSteps: price, lots, escrow: { token, amount: escrow } },
    };
}
/**
 * A market order: fills `lots` now against resting orders at `priceSteps` or better, best price
 * first. Bought CT stays in the shadow account; USDC from a sale comes back into the vault's notes.
 */
export async function arcxMarketOrder(p, account, params) {
    const m = await arcxMarket(p, params.market);
    if (!m.active)
        throw new Error(`ArcX market ${m.id} is not open`);
    const lots = positive(params.lots, "--lots");
    const limit = positive(params.priceSteps, "--price");
    if (lots < m.minLots)
        throw new Error(`at least ${m.minLots} lots in this market`);
    const buying = params.side === "buy";
    const makers = (params.open ?? (await arcxOpenOrders(p)))
        .filter((o) => arcxOrderIsOpen(o) &&
        o.market === m.id &&
        o.side !== params.side &&
        o.owner !== account &&
        o.makerFeeBps === m.makerFeeBps &&
        o.takerFeeBps === m.takerFeeBps &&
        (buying ? o.priceSteps <= limit : o.priceSteps >= limit))
        .sort((a, b) => (a.priceSteps === b.priceSteps ? (a.id < b.id ? -1 : 1) : (buying ? a.priceSteps < b.priceSteps : a.priceSteps > b.priceSteps) ? -1 : 1));
    let left = lots;
    // A buyer pays at most `quote` (its fee comes out of the points); a seller gets at least `net`.
    let quote = 0n;
    let net = 0n;
    const route = [];
    for (const o of makers) {
        if (left === 0n || route.length === 64)
            break;
        const fill = left < o.remainingLots ? left : o.remainingLots;
        const paid = fill * o.priceSteps * m.quoteLot;
        route.push(o.id);
        quote += paid;
        net += paid - (paid * m.takerFeeBps) / 10000n;
        left -= fill;
    }
    if (left > 0n)
        throw new Error(`only ${lots - left} lots are offered at that price or better`);
    const [token, escrow] = buying ? [m.quote, quote] : [m.base, lots * m.baseLot];
    const quoteLimit = buying ? quote : net;
    return {
        app: "arcx",
        needs: [{ token, amount: escrow }],
        calls: [
            approve(token, ARCX.ctOrderbook, escrow),
            shadowCall(ARCX.ctOrderbook, "create_market_and_match", [
                m.id,
                buying ? 0n : 1n,
                ...u256(limit),
                ...u256(lots),
                ...u256(quoteLimit),
                BigInt(route.length),
                ...route,
            ]),
        ],
        collect: buying ? [] : [{ token: m.quote, policy: { type: "diff" } }],
        // usdc: what a buy pays at most, or what a sale gets at least.
        details: { market: m.id, side: params.side, lots, usdc: buying ? quote : net, makers: route },
    };
}
/** Cancels one of the shadow account's open orders; refunded USDC comes back into the vault's notes, CT stays. */
export async function arcxCancel(p, account, params) {
    const o = await arcxOrder(p, params.order);
    if (o.owner !== account)
        throw new Error(`order ${o.id} is not the shadow account's`);
    if (!arcxOrderIsOpen(o))
        throw new Error(`order ${o.id} is not open`);
    const m = await arcxMarket(p, o.market);
    return {
        app: "arcx",
        needs: [],
        calls: [shadowCall(ARCX.ctOrderbook, "cancel_order", [o.id])],
        collect: o.side === "buy" ? [{ token: m.quote, policy: { type: "diff" } }] : [],
        details: { order: o.id, market: o.market, side: o.side, remainingLots: o.remainingLots },
    };
}
