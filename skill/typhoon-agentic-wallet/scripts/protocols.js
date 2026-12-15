// The protocols the agent can use privately, through their STRK20 adapters, and how each use is
// built: a swap, stake or loan is an `InteractionIntent`; a bridge out is a `BridgeOutIntent`; a
// claim of USDC bridged in is an `InflowIntent`. `TyphoonAgent.execute` declares, proves and
// settles each like a payment.
//
// A contract interaction moves `amountIn` of one token from the vault's notes to the protocol's
// adapter. In the same transaction the registry's settle calls the adapter's `privacy_invoke`,
// which trades or stakes it and approves what it got to its caller (the registry); the registry
// checks that at least `minOut` came back and deposits it into the vault's open note. The owner
// allows each adapter in the guardrails; the guardrails derive refuses any other, and counts the
// input against the token's limits like a payment.
//
// Checked on Starknet mainnet on 2026-12-06: each adapter's ABI, and a simulated `privacy_invoke`
// of each (with a live quote) from a caller other than the pool, which returned one deposit of
// the output token and approved that caller for it.
//
// The quote services see the two tokens and the amount, never the vault: no address is sent to
// them. `minOut` is what protects the vault from a bad price (the settle reverts below it): it is
// the quote less the slippage. The agent sets it, and the adapter's calldata (an AVNU route, an
// Ekubo router) is the agent's too, so the guardrails derive also requires `minOut` to be worth at
// least the input less 5% at the prices the registry kept (`TY_MIN_OUT_TOO_LOW`): a compromised
// agent can lose at most that much of what it swaps, within the owner's limits. Both tokens must
// be priced by the registry (Ekubo's average, or a vault share's through its asset).
import { num, shortString, transaction } from "starknet";
import { FELT_PRIME, U128_MAX } from "./constants.js";
import { computeIdentityKey, poseidon } from "./crypto.js";
import { SHADOW_ACCOUNTS_MAINNET } from "./shadow.js";
const big = (x) => BigInt(num.toHex(x));
const hex = (x) => num.toHex(x);
/** Starknet mainnet tokens and contracts the builders use. */
export const MAINNET = {
    STRK: 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn,
    /** Endur's liquid-staking vault (ERC-4626; its asset is STRK). */
    XSTRK: 0x028d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0an,
    /** Ekubo Router V3.0.13 (docs.ekubo.org, Starknet contract addresses): the anonymizer swaps through it. */
    EKUBO_ROUTER: 0x0199741822c2dc722f6f605204f35e56dbc23bceed54818168c4c49e4fb8737en,
    /** Circle's native USDC on Starknet: the token the Privacy Bridge moves. */
    USDC: 0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fbn,
};
/** The protocols with a STRK20 adapter on Starknet mainnet, and StarkWare's Shadow Accounts (./shadow.ts). */
export const MAINNET_PROTOCOLS = [
    {
        id: "avnu",
        name: "AVNU swaps",
        description: "swap tokens at the best price AVNU finds across Starknet exchanges",
        adapter: 0x0426dcd1ab5fa2f852f138d07cb37708b00a4db999677fe2d0c9a440702dbe5en,
    },
    {
        id: "ekubo",
        name: "Ekubo swaps",
        description: "swap tokens on Ekubo's pools",
        adapter: 0x029c55514b13a1198ff004ff4e52d282bf98daf4c5c0dfc0303c390ec6615c15n,
    },
    {
        id: "endur",
        name: "Endur staking",
        description: "stake STRK for xSTRK, which earns staking rewards",
        adapter: 0x030dee638065962eb3642ca54aa48e9e2cd98536bc90b64b99bb306c1db30698n,
    },
    {
        id: "vesu",
        name: "Vesu lending",
        description: "lend tokens on Vesu to earn interest, and take them back",
        adapter: 0x028b49bc7a48b92d06d436d90e889729d7161dfc2fef3f16b674029bf7abc336n,
    },
    {
        id: "bridge-out",
        name: "Privacy Bridge out",
        description: "send USDC to an address on Ethereum, Base, Arbitrum, Optimism or Polygon, including OFFMARKET on Polygon",
        adapter: 0x009067f35d2cab3cb933f3d78793660402026f8fa31e041ca2cab4a8e9a49092n,
    },
    {
        id: "bridge-in",
        name: "Privacy Bridge in",
        description: "receive USDC sent from Ethereum, Base, Arbitrum, Optimism or Polygon, including back from OFFMARKET",
        adapter: 0x03a7e7f34e530f8ec00b1ff7eaca90a136311d9da7cb17a73203f813b56c86cbn,
    },
    {
        id: "shadow",
        name: "Shadow accounts",
        description: "use other Starknet apps (Troves, Opus, SuperVega, ArcX and more) from private accounts of the vault's, with money it moves there within your limits",
        adapter: SHADOW_ACCOUNTS_MAINNET,
    },
];
/**
 * Starknet Sepolia (test network): Typhoon's test deployment (e2e/sepolia/.state/deployment.json and
 * ops/DEPLOY.md, "Sepolia DeFi"). The adapters are StarkWare's reference Ekubo swap and Vesu lending
 * anonymizers deployed next to the test STRK20 pool; Ekubo is Ekubo's own Sepolia core and router.
 * Vesu has no deployment on Sepolia: "lending" there is the test vault tvUSD (an ERC-4626 vault over
 * tUSD, priced by the registry), through the same Vesu anonymizer. A fresh e2e deployment changes
 * every address below.
 */
export const SEPOLIA = {
    STRK: 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn,
    TUSD: 0x0435a116cb38a8fb7430cf9490dac5f7c356a6e5c5f6a399eb69d0c63c3047e8n,
    TBTC: 0x022dfed7535d063db99aa4bfe3dd851f0d69efe60593d79c6c617533d184cd5fn,
    TVUSD: 0x0754d630798af823cb5829956c50fa7fbb4cfde3a6fa6c624351a6e59d8fd161n,
    /** Ekubo's Sepolia Router V3.0.13 (ekubo.org docs, Starknet Sepolia contracts). */
    EKUBO_ROUTER: 0x0045f933adf0607292468ad1c1dedaa74d5ad166392590e72676a34d01d7b763n,
};
export const SEPOLIA_PROTOCOLS = [
    {
        id: "ekubo",
        name: "Ekubo swaps (Sepolia)",
        description: "swap STRK and tUSD, or tUSD and tBTC, on Ekubo's Sepolia pools",
        adapter: 0x03fde8da899f03edf41267a579d41e0f2135d2657afefc8b3ca3bc33b76aeeccn,
    },
    {
        id: "vesu",
        name: "Vesu lending (Sepolia test vault)",
        description: "lend tUSD for tvUSD shares, and take it back",
        adapter: 0x073d3b396b15e0b67d06acbbc6aa9a51ef8b09224fe9e42ef2632bbe1cebd79an,
    },
];
/** The Ekubo pools on Sepolia with liquidity at the registry's prices (one pool per pair: no multi-hop). */
export const SEPOLIA_EKUBO_POOLS = [
    // STRK/tUSD, 0.05% fee (created 2026-12-14 at the registry's STRK price, about 0.0163 tUSD).
    { token0: SEPOLIA.TUSD, token1: SEPOLIA.STRK, fee: 170141183460469235273462165868118016n, tickSpacing: 1000n, extension: 0n },
    // tUSD/tBTC, 0.3% fee (created 2026-12-14 at the registry's tBTC price, about 47955 tUSD).
    { token0: SEPOLIA.TBTC, token1: SEPOLIA.TUSD, fee: 1020847100762815411640772995208708096n, tickSpacing: 1000n, extension: 0n },
];
/** The lending markets on Sepolia: the test vault tvUSD over tUSD (StarkWare's mock Vesu vault, redeem rate 1). */
export const SEPOLIA_VESU_MARKETS = [{ symbol: "tvUSD", vToken: SEPOLIA.TVUSD, asset: SEPOLIA.TUSD }];
/** The known protocols on `chainId` (mainnet's, and Typhoon's Sepolia test deployment's). */
export function protocolsFor(chainId) {
    if (chainId === "SN_MAIN")
        return MAINNET_PROTOCOLS;
    if (chainId === "SN_SEPOLIA")
        return SEPOLIA_PROTOCOLS;
    return [];
}
export function protocolById(chainId, id) {
    const protocol = protocolsFor(chainId).find((p) => p.id === id);
    if (!protocol) {
        const known = protocolsFor(chainId).map((p) => p.id);
        throw new Error(`no protocol "${id}" on ${chainId}${known.length ? ` (known: ${known.join(", ")})` : ""}`);
    }
    return protocol;
}
const DEFAULT_SWAP_SLIPPAGE_BPS = 100;
const DEFAULT_STAKE_SLIPPAGE_BPS = 50;
function checkAmount(amount) {
    if (amount <= 0n || amount > U128_MAX)
        throw new Error("the amount must be positive and fit in 128 bits");
}
function minimumOf(quoted, options, defaultBps) {
    if (options.minOut !== undefined) {
        if (options.minOut <= 0n || options.minOut > U128_MAX)
            throw new Error("the minimum to receive must be positive and fit in 128 bits");
        return options.minOut;
    }
    const bps = options.slippageBps ?? defaultBps;
    if (!Number.isInteger(bps) || bps < 0 || bps >= 10_000)
        throw new Error("the slippage must be a whole number of basis points below 10000");
    const minOut = (quoted * BigInt(10_000 - bps)) / 10000n;
    if (minOut <= 0n)
        throw new Error("the quote is too small to set a minimum to receive");
    return minOut;
}
async function getJson(send, service, url, body) {
    let response;
    try {
        response = await send(url, body === undefined
            ? { signal: AbortSignal.timeout(20_000) }
            : {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(20_000),
            });
    }
    catch (error) {
        throw new Error(`${service} could not be reached: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new Error(`${service} answered ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    }
    return response.json();
}
// ------------------------------------------------------------------------------------------------
// AVNU: its API builds the route (`private: true` routes through its STRK20 helper); the helper's
// `privacy_invoke(buy_token, calls: Span<Call>, note_id)` runs the calls and returns the output.
const AVNU_API = "https://starknet.api.avnu.fi";
export async function avnuSwap(request, options = {}) {
    const send = options.fetch ?? fetch;
    const adapter = protocolById("SN_MAIN", "avnu").adapter;
    const tokenIn = big(request.tokenIn);
    const tokenOut = big(request.tokenOut);
    const amountIn = request.amountIn;
    checkAmount(amountIn);
    if (tokenIn === tokenOut)
        throw new Error("the two tokens must differ");
    const query = new URLSearchParams({ sellTokenAddress: hex(tokenIn), buyTokenAddress: hex(tokenOut), sellAmount: hex(amountIn), size: "1" });
    const quotes = (await getJson(send, "AVNU", `${AVNU_API}/swap/v3/quotes?${query}`));
    const quote = Array.isArray(quotes) ? quotes[0] : undefined;
    if (!quote?.quoteId || !quote.buyAmount)
        throw new Error("AVNU has no route for this pair and amount");
    if (big(quote.sellTokenAddress ?? 0) !== tokenIn || big(quote.buyTokenAddress ?? 0) !== tokenOut || BigInt(quote.sellAmount ?? -1) !== amountIn) {
        throw new Error("AVNU quoted another trade than the one asked");
    }
    const quoted = BigInt(quote.buyAmount);
    const minOut = minimumOf(quoted, options, DEFAULT_SWAP_SLIPPAGE_BPS);
    const slippageBps = options.slippageBps ?? DEFAULT_SWAP_SLIPPAGE_BPS;
    const built = (await getJson(send, "AVNU", `${AVNU_API}/swap/v3/build`, {
        quoteId: String(quote.quoteId),
        slippage: slippageBps / 10_000,
        private: true,
    }));
    if (!built.executorAddress || big(built.executorAddress) !== adapter) {
        throw new Error(`AVNU's private swap would run through ${built.executorAddress ?? "nothing"}, not its STRK20 helper ${hex(adapter)}`);
    }
    if (!Array.isArray(built.calls) || built.calls.length === 0)
        throw new Error("AVNU built no swap");
    const calls = transaction.fromCallsToExecuteCalldata_cairo1(built.calls).map((x) => BigInt(x));
    return {
        kind: "interact",
        protocol: "avnu",
        adapter,
        tokenIn,
        amountIn,
        tokenOut,
        minOut,
        quoted,
        calldata: (noteId) => [tokenOut, ...calls, noteId],
    };
}
// ------------------------------------------------------------------------------------------------
// Ekubo: its quoter finds the route; the anonymizer's `privacy_invoke(router_addr, in_token,
// out_token, in_amount: u128, swaps: Array<PrivateSwap>, minimum_received: u256, note_id)` swaps
// it through Ekubo's router (PrivateSwap = { input_amount: u128, route: Array<{ pool_key, skip_ahead }> }).
const EKUBO_QUOTER = "https://prod-api-quoter.ekubo.org";
/** Ekubo's quoter names Starknet mainnet by its chain id in decimal. */
const EKUBO_SN_MAIN = BigInt(shortString.encodeShortString("SN_MAIN")).toString();
/** Ekubo's sqrt-ratio limits: a swap selling token1 may push the price up to MAX, one selling token0 down to MIN. */
const EKUBO_MAX_SQRT_RATIO = 6277100250585753475930931601400621808602321654880405518632n;
const EKUBO_MIN_SQRT_RATIO = 18446748437148339061n;
/**
 * Sepolia: no quoter service. The route is the one pool of the pair (SEPOLIA_EKUBO_POOLS), quoted by
 * Ekubo's router itself (`quote_swap`, a view). StarkWare's reference anonymizer takes one hop:
 * `privacy_invoke(router, token_in, amount: i129, pool_key, minimum_received: u256, skip_ahead, note_id)`.
 */
async function ekuboSwapSepolia(provider, request, options) {
    if (!provider)
        throw new Error("Ekubo on Sepolia needs the node to quote");
    const adapter = protocolById("SN_SEPOLIA", "ekubo").adapter;
    const tokenIn = big(request.tokenIn);
    const tokenOut = big(request.tokenOut);
    const amountIn = request.amountIn;
    checkAmount(amountIn);
    if (tokenIn === tokenOut)
        throw new Error("the two tokens must differ");
    const key = SEPOLIA_EKUBO_POOLS.find((k) => (k.token0 === tokenIn && k.token1 === tokenOut) || (k.token1 === tokenIn && k.token0 === tokenOut));
    if (!key)
        throw new Error("Ekubo on Sepolia has pools for STRK/tUSD and tUSD/tBTC only");
    const keyFelts = [key.token0, key.token1, key.fee, key.tickSpacing, key.extension];
    const limit = tokenIn === key.token1 ? EKUBO_MAX_SQRT_RATIO : EKUBO_MIN_SQRT_RATIO;
    const delta = await provider.callContract({
        contractAddress: hex(SEPOLIA.EKUBO_ROUTER),
        entrypoint: "quote_swap",
        calldata: [...keyFelts, limit & ((1n << 128n) - 1n), limit >> 128n, 0n, tokenIn, amountIn, 0n].map(hex),
    });
    // Delta { amount0: i129, amount1: i129 }: what the pool takes (+) and gives (-).
    const [mag0, sign0, mag1, sign1] = delta.map((x) => BigInt(x));
    const [outMag, outSign] = tokenOut === key.token0 ? [mag0, sign0] : [mag1, sign1];
    const quoted = outSign === 1n ? outMag : 0n;
    if (quoted <= 0n)
        throw new Error("Ekubo quoted nothing back for this pair and amount");
    const minOut = minimumOf(quoted, options, DEFAULT_SWAP_SLIPPAGE_BPS);
    return {
        kind: "interact",
        protocol: "ekubo",
        adapter,
        tokenIn,
        amountIn,
        tokenOut,
        minOut,
        quoted,
        calldata: (noteId) => [SEPOLIA.EKUBO_ROUTER, tokenIn, amountIn, 0n, ...keyFelts, minOut, 0n, 0n, noteId],
    };
}
export async function ekuboSwap(request, options = {}) {
    if (options.chainId === "SN_SEPOLIA")
        return ekuboSwapSepolia(options.provider, request, options);
    const send = options.fetch ?? fetch;
    const adapter = protocolById("SN_MAIN", "ekubo").adapter;
    const tokenIn = big(request.tokenIn);
    const tokenOut = big(request.tokenOut);
    const amountIn = request.amountIn;
    checkAmount(amountIn);
    if (tokenIn === tokenOut)
        throw new Error("the two tokens must differ");
    const quote = (await getJson(send, "Ekubo", `${EKUBO_QUOTER}/${EKUBO_SN_MAIN}/${amountIn}/${hex(tokenIn)}/${hex(tokenOut)}`));
    if (!Array.isArray(quote.splits) || quote.splits.length === 0 || quote.total_calculated === undefined) {
        throw new Error("Ekubo has no route for this pair and amount");
    }
    const swaps = [];
    let spent = 0n;
    for (const split of quote.splits) {
        const input = BigInt(split.amount_specified);
        if (input <= 0n || !Array.isArray(split.route) || split.route.length === 0)
            throw new Error("Ekubo quoted a malformed route");
        spent += input;
        swaps.push(input, BigInt(split.route.length));
        for (const node of split.route) {
            const key = node.pool_key;
            swaps.push(big(key.token0), big(key.token1), BigInt(key.fee), BigInt(key.tick_spacing), big(key.extension), BigInt(node.skip_ahead));
        }
    }
    if (spent !== amountIn)
        throw new Error("Ekubo's route does not spend exactly the amount");
    const quoted = BigInt(quote.total_calculated);
    if (quoted <= 0n)
        throw new Error("Ekubo quoted nothing back");
    const minOut = minimumOf(quoted, options, DEFAULT_SWAP_SLIPPAGE_BPS);
    const route = [MAINNET.EKUBO_ROUTER, tokenIn, tokenOut, amountIn, BigInt(quote.splits.length), ...swaps];
    return {
        kind: "interact",
        protocol: "ekubo",
        adapter,
        tokenIn,
        amountIn,
        tokenOut,
        minOut,
        quoted,
        // minimum_received is a u256: low, high.
        calldata: (noteId) => [...route, minOut, 0n, noteId],
    };
}
// ------------------------------------------------------------------------------------------------
// Endur: the anonymizer's `privacy_invoke(in_token, out_token, assets: u256, note_id)` deposits
// STRK into xSTRK; the quote is xSTRK's own `preview_deposit`.
export async function endurStake(provider, amountIn, options = {}) {
    const adapter = protocolById("SN_MAIN", "endur").adapter;
    checkAmount(amountIn);
    const shares = await provider.callContract({
        contractAddress: hex(MAINNET.XSTRK),
        entrypoint: "preview_deposit",
        calldata: [hex(amountIn), "0x0"],
    });
    const quoted = BigInt(shares[0]) + (BigInt(shares[1] ?? 0) << 128n);
    if (quoted <= 0n)
        throw new Error("Endur quoted no xSTRK for this amount");
    // The share price only rises (rewards), a little, between the quote and the settle.
    const minOut = minimumOf(quoted, options, DEFAULT_STAKE_SLIPPAGE_BPS);
    return {
        kind: "interact",
        protocol: "endur",
        adapter,
        tokenIn: MAINNET.STRK,
        amountIn,
        tokenOut: MAINNET.XSTRK,
        minOut,
        quoted,
        calldata: (noteId) => [MAINNET.STRK, MAINNET.XSTRK, amountIn, 0n, noteId],
    };
}
/** Vesu's Prime pool markets on mainnet (each vToken's `asset()`, read on 2026-12-06). */
export const VESU_MARKETS = [
    { symbol: "vUSDC", vToken: 0x00387e8ddbb1ab36ca08874d9abc702ef4872ad600dcf76b7f240b71d7bc4e65n, asset: 0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fbn },
    { symbol: "vSTRK", vToken: 0x06d6d2bf905dd199c78f2e421521d8473042737be9f47904e7578536c10f279dn, asset: 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn },
    { symbol: "vETH", vToken: 0x006ac248c18c69e57573aa3eeccbb7f8cd29e3024561be252ee7b34b96c1043en, asset: 0x049d36570d4e46f48e99674bd3fcc84644ddd6b96f7c741b1562b82f9e004dc7n },
    { symbol: "vWBTC", vToken: 0x04ecb0667140b9f45b067d026953ed79f22723f1cfac05a7b26c3ac06c88f56cn, asset: 0x03fe2b97c1fd336e750087d68b9b867997fd64a2661ff3ca5a7c771641e8e7acn },
    { symbol: "vUSDT", vToken: 0x06be9f8980779930045b93c295105c6810d38191ec522b5175ddf7dbf9b22f9dn, asset: 0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8n },
    { symbol: "vxSTRK", vToken: 0x073f369a935c8d8c9c793b371c5d384988060a96e7b11fb1dd2e5718d34639adn, asset: 0x028d709c875c0ceac3dce7065bec5328186dc89fe254527084d1689910954b0an },
    { symbol: "vwstETH", vToken: 0x07d231447ac838f45740ed823c3ae0982d94377bc9f165f751a371a41e9c1740n, asset: 0x0057912720381af14b0e5c87aa4718ed5e527eab60b3801ebf702ab09139e38bn },
    { symbol: "vUSDC.e", vToken: 0x00079c83c3eb20df05d9e3ebdd45990060101bd126666181de622e432948f3e9n, asset: 0x053c91253bc9682c04929ca02ed00b3e423f6710d2ee7e0d5ebb06f3ecf368a8n },
    { symbol: "vxWBTC", vToken: 0x00beb129889ac800bb84a8d31dfaa39c8710ee8f6310386ee03a37e79e6d7e1fn, asset: 0x06a567e68c805323525fe1649adb80b03cddf92c23d2629a6779f54192dffc13n },
];
async function readU256(provider, contract, entrypoint, amount) {
    const out = await provider.callContract({ contractAddress: hex(contract), entrypoint, calldata: [hex(amount), "0x0"] });
    return BigInt(out[0]) + (BigInt(out[1] ?? 0) << 128n);
}
/** The Vesu market of `token` (the token lent or its vToken), checked against the vToken's `asset()`. */
export async function vesuMarket(provider, token) {
    const wanted = big(token);
    const market = VESU_MARKETS.find((m) => m.vToken === wanted || m.asset === wanted);
    if (!market)
        throw new Error(`Vesu has no market for ${hex(wanted)}`);
    const asset = big((await provider.callContract({ contractAddress: hex(market.vToken), entrypoint: "asset" }))[0]);
    if (asset !== market.asset)
        throw new Error(`Vesu's ${market.symbol} now lends ${hex(asset)}, not ${hex(market.asset)}`);
    return market;
}
/** Sepolia's lending market of `token` (the asset or its share token), checked against the share's `asset()`. */
async function sepoliaMarket(provider, token) {
    const wanted = big(token);
    const market = SEPOLIA_VESU_MARKETS.find((m) => m.vToken === wanted || m.asset === wanted);
    if (!market)
        throw new Error(`lending on Sepolia takes tUSD only (it gets tvUSD shares), not ${hex(wanted)}`);
    const asset = big((await provider.callContract({ contractAddress: hex(market.vToken), entrypoint: "asset" }))[0]);
    if (asset !== market.asset)
        throw new Error(`${market.symbol} now lends ${hex(asset)}, not ${hex(market.asset)}`);
    return market;
}
/** What one share (1e18) of a Sepolia test vault is worth in its asset (`convert_to_assets`). */
async function sepoliaShareValue(provider, vToken) {
    const one = 10n ** 18n;
    const value = await readU256(provider, vToken, "convert_to_assets", one);
    if (value <= 0n)
        throw new Error("the lending vault reports no value for its shares");
    return { one, value };
}
async function vesuLendSepolia(provider, token, amountIn, options) {
    const adapter = protocolById("SN_SEPOLIA", "vesu").adapter;
    checkAmount(amountIn);
    const market = await sepoliaMarket(provider, token);
    if (market.vToken === big(token))
        throw new Error("give the token to lend (tUSD), not its share token");
    const { one, value } = await sepoliaShareValue(provider, market.vToken);
    const quoted = (amountIn * one) / value;
    if (quoted <= 0n)
        throw new Error("the lending vault quoted no shares for this amount");
    const minOut = minimumOf(quoted, options, DEFAULT_STAKE_SLIPPAGE_BPS);
    return { kind: "interact", protocol: "vesu", adapter, tokenIn: market.asset, amountIn, tokenOut: market.vToken, minOut, quoted, calldata: (noteId) => [0n, market.asset, market.vToken, amountIn, 0n, noteId] };
}
async function vesuUnlendSepolia(provider, token, shares, options) {
    const adapter = protocolById("SN_SEPOLIA", "vesu").adapter;
    checkAmount(shares);
    const market = await sepoliaMarket(provider, token);
    const { one, value } = await sepoliaShareValue(provider, market.vToken);
    const assets = (shares * value) / one;
    if (assets <= 0n || assets > U128_MAX)
        throw new Error("the lending vault quoted nothing back for these shares");
    if (options.minOut !== undefined && options.minOut > assets)
        throw new Error(`these shares are worth ${assets}, below the minimum asked`);
    // The test vault redeems shares (StarkWare's mock Vesu vault, redeem rate 1): the amount is the shares.
    return { kind: "interact", protocol: "vesu", adapter, tokenIn: market.vToken, amountIn: shares, tokenOut: market.asset, minOut: assets, quoted: assets, calldata: (noteId) => [1n, market.vToken, market.asset, shares, 0n, noteId] };
}
/** Lends `amountIn` of `token` on Vesu: the vault gets the market's vToken shares, which earn interest. */
export async function vesuLend(provider, token, amountIn, options = {}) {
    if (options.chainId === "SN_SEPOLIA")
        return vesuLendSepolia(provider, token, amountIn, options);
    const adapter = protocolById("SN_MAIN", "vesu").adapter;
    checkAmount(amountIn);
    const market = await vesuMarket(provider, token);
    if (market.vToken === big(token))
        throw new Error("give the token to lend, not its Vesu vToken");
    const quoted = await readU256(provider, market.vToken, "preview_deposit", amountIn);
    if (quoted <= 0n)
        throw new Error("Vesu quoted no shares for this amount");
    // The share price only rises (interest), a little, between the quote and the settle.
    const minOut = minimumOf(quoted, options, DEFAULT_STAKE_SLIPPAGE_BPS);
    return {
        kind: "interact",
        protocol: "vesu",
        adapter,
        tokenIn: market.asset,
        amountIn,
        tokenOut: market.vToken,
        minOut,
        quoted,
        calldata: (noteId) => [0n, market.asset, market.vToken, amountIn, 0n, noteId],
    };
}
/**
 * Takes back what `shares` of a Vesu vToken are worth (`token`: the vToken or the token it lends).
 * The helper withdraws exactly the quoted amount (`preview_redeem(shares)`), so that is the
 * minimum too; the shares the interest accrued until the settle saves stay with the helper (dust).
 */
export async function vesuUnlend(provider, token, shares, options = {}) {
    if (options.chainId === "SN_SEPOLIA")
        return vesuUnlendSepolia(provider, token, shares, options);
    const adapter = protocolById("SN_MAIN", "vesu").adapter;
    checkAmount(shares);
    const market = await vesuMarket(provider, token);
    const assets = await readU256(provider, market.vToken, "preview_redeem", shares);
    if (assets <= 0n || assets > U128_MAX)
        throw new Error("Vesu quoted nothing back for these shares");
    if (options.minOut !== undefined && options.minOut > assets)
        throw new Error(`these shares are worth ${assets}, below the minimum asked`);
    return {
        kind: "interact",
        protocol: "vesu",
        adapter,
        tokenIn: market.vToken,
        amountIn: shares,
        tokenOut: market.asset,
        minOut: assets,
        quoted: assets,
        calldata: (noteId) => [1n, market.vToken, market.asset, assets, 0n, noteId],
    };
}
// ------------------------------------------------------------------------------------------------
// Privacy Bridge (StarkWare's STRK20 adapters over Circle's CCTP; Starknet is CCTP domain 25).
//
// Out: the outbound adapter's `privacy_invoke(BuyParams { mint_recipient, amount, max_fee,
// min_finality_threshold, destination_domain })` burns USDC on Starknet; Circle's Forwarding
// Service mints it to `mint_recipient` on the destination chain, less Circle's fees (at most
// `max_fee`). Typhoon runs it in two agent transactions (`BridgeOutIntent`).
//
// In: someone burns USDC on an EVM chain with `depositForBurnWithHook`, minting to the inbound
// adapter, which only it may receive (`destinationCaller`), with the vault's commitment as
// `hookData`: h(h(identity_key, 'pmp-return', source_domain), nonce), identity_key being the pool's
// h(IDENTITY_KEY_TAG, vault, viewing key, inbound adapter). Once Circle attests the burn, the agent
// claims it (`InflowIntent`): the pool recomputes the commitment for the vault, the adapter checks
// the message carries it, mints, and pays the USDC into the vault's open note.
export const PRIVACY_BRIDGE = {
    /** Starknet's CCTP domain. */
    STARKNET_DOMAIN: 25,
    /** Circle's attestation service (fees, attested messages). */
    IRIS: "https://iris-api.circle.com",
    /** Circle's TokenMessengerV2, at this address on each EVM chain below. */
    TOKEN_MESSENGER_V2: "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d",
    /** The inbound adapter's tag for a transfer bridged in (`dapp_name`). */
    RETURN_TAG: BigInt(shortString.encodeShortString("pmp-return")),
    /** CCTP finality thresholds: fast (seconds, a small fee) and standard (no protocol fee, slower). */
    FAST: 1000,
    STANDARD: 2000,
    /** A transfer in names one of this many commitments (nonces), so a claim can find it. */
    NONCES: 1024,
};
/** The chains StarkWare's Privacy Bridge serves on mainnet (its configuration's CCTP rows). */
export const CCTP_CHAINS = [
    { name: "ethereum", domain: 0, chainId: 1, usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
    { name: "optimism", domain: 2, chainId: 10, usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85" },
    { name: "arbitrum", domain: 3, chainId: 42161, usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" },
    { name: "base", domain: 6, chainId: 8453, usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    { name: "polygon", domain: 7, chainId: 137, usdc: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359" },
];
/** A chain of `CCTP_CHAINS` by name or CCTP domain. */
export function cctpChain(nameOrDomain) {
    const key = String(nameOrDomain).toLowerCase();
    const chain = CCTP_CHAINS.find((c) => c.name === key || String(c.domain) === key);
    if (!chain)
        throw new Error(`the Privacy Bridge does not reach "${nameOrDomain}" (known: ${CCTP_CHAINS.map((c) => c.name).join(", ")})`);
    return chain;
}
/** An EVM address (0x and 40 hex digits) as a number: CCTP's `mint_recipient`. */
export function evmAddress(text) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(text))
        throw new Error("not an EVM address (0x and 40 hex digits)");
    const value = BigInt(text);
    if (value === 0n)
        throw new Error("the zero address cannot receive");
    return value;
}
/**
 * Circle's fee cap for a burn of `amount` (CCTP's `max_fee`), from Iris's quote, as StarkWare's
 * bridge computes it: the Forwarding Service's fee (median, rounded up) when Circle submits the
 * mint, plus the protocol fee for the finality (basis points of the amount, rounded up).
 */
export async function cctpMaxFee(route, amount, finality, send = fetch) {
    const rows = (await getJson(send, "Circle", `${PRIVACY_BRIDGE.IRIS}/v2/burn/USDC/fees/${route.source}/${route.destination}?forward=${route.forward}`));
    const row = Array.isArray(rows) ? rows.find((r) => r.finalityThreshold === finality) : undefined;
    if (!row || typeof row.minimumFee !== "number" || !Number.isFinite(row.minimumFee) || row.minimumFee < 0) {
        throw new Error(`Circle quoted no fee for finality ${finality} from domain ${route.source} to ${route.destination}`);
    }
    let forwardFee = 0n;
    if (route.forward) {
        const med = row.forwardFee?.med;
        if (typeof med !== "number" || !Number.isFinite(med) || med < 0)
            throw new Error("Circle quoted no forwarding fee for this route");
        forwardFee = BigInt(Math.ceil(med));
    }
    const bpsScaled = BigInt(Math.ceil(row.minimumFee * 100));
    return forwardFee + (amount * bpsScaled + 999999n) / 1000000n;
}
/** A bridge out of USDC, its fee cap quoted by Circle. */
export async function bridgeOut(request) {
    const chain = cctpChain(request.chain);
    checkAmount(request.amount);
    const mintRecipient = evmAddress(request.to);
    const finality = request.fast ? PRIVACY_BRIDGE.FAST : PRIVACY_BRIDGE.STANDARD;
    const maxFee = request.maxFee ??
        (await cctpMaxFee({ source: PRIVACY_BRIDGE.STARKNET_DOMAIN, destination: chain.domain, forward: true }, request.amount, finality, request.fetch));
    if (maxFee >= request.amount)
        throw new Error(`the amount does not cover Circle's fees (up to ${maxFee} base units)`);
    return {
        kind: "bridge-out",
        chain: chain.name,
        adapter: protocolById("SN_MAIN", "bridge-out").adapter,
        token: MAINNET.USDC,
        amount: request.amount,
        mintRecipient,
        maxFee,
        minFinalityThreshold: BigInt(finality),
        destinationDomain: BigInt(chain.domain),
    };
}
/** The inbound adapter's `privacy_compute`: h(h(identity_key, 'pmp-return', source_domain), nonce). */
export function bridgeInCommitment(identityKey, sourceDomain, nonce) {
    return poseidon([poseidon([identityKey, PRIVACY_BRIDGE.RETURN_TAG, BigInt(sourceDomain)]), nonce]);
}
/** The vault's commitment for a transfer bridged in from `sourceDomain` (the burn's `hookData`). */
export function inboundCommitment(vault, viewingKey, sourceDomain, nonce) {
    const identityKey = computeIdentityKey(vault, viewingKey, protocolById("SN_MAIN", "bridge-in").adapter);
    return bridgeInCommitment(identityKey, sourceDomain, nonce);
}
const bytes32 = (x) => `0x${x.toString(16).padStart(64, "0")}`;
export async function bridgeInInstructions(request) {
    const chain = cctpChain(request.chain);
    // A fresh commitment for each transfer, so two transfers to the vault do not look alike.
    const nonce = request.nonce ?? BigInt(randomBelow(PRIVACY_BRIDGE.NONCES));
    if (nonce < 0n || nonce >= BigInt(PRIVACY_BRIDGE.NONCES))
        throw new Error(`the nonce must be below ${PRIVACY_BRIDGE.NONCES}`);
    const finality = request.fast ? PRIVACY_BRIDGE.FAST : PRIVACY_BRIDGE.STANDARD;
    const inbound = bytes32(protocolById("SN_MAIN", "bridge-in").adapter);
    let maxFee;
    if (request.amount !== undefined) {
        checkAmount(request.amount);
        // Into Starknet nobody forwards: the agent's claim mints. Only the protocol fee.
        maxFee = await cctpMaxFee({ source: chain.domain, destination: PRIVACY_BRIDGE.STARKNET_DOMAIN, forward: false }, request.amount, finality, request.fetch);
        if (maxFee >= request.amount)
            throw new Error(`the amount does not cover Circle's fees (up to ${maxFee} base units)`);
    }
    return {
        chain: chain.name,
        chainId: chain.chainId,
        usdc: chain.usdc,
        tokenMessenger: PRIVACY_BRIDGE.TOKEN_MESSENGER_V2,
        call: {
            function: "depositForBurnWithHook",
            amount: request.amount?.toString(),
            destinationDomain: PRIVACY_BRIDGE.STARKNET_DOMAIN,
            mintRecipient: inbound,
            burnToken: chain.usdc,
            destinationCaller: inbound,
            maxFee: maxFee?.toString(),
            minFinalityThreshold: finality,
            hookData: bytes32(inboundCommitment(request.vault, request.viewingKey, chain.domain, nonce)),
        },
        nonce,
    };
}
function randomBelow(n) {
    const word = new Uint32Array(1);
    crypto.getRandomValues(word);
    return word[0] % n;
}
const word = (b, at, len = 32) => {
    if (b.length < at + len)
        throw new Error("the CCTP message is too short");
    let x = 0n;
    for (let i = at; i < at + len; i++)
        x = (x << 8n) | BigInt(b[i]);
    return x;
};
export function parseCctpMessage(message) {
    return {
        sourceDomain: Number(word(message, 4, 4)),
        destinationDomain: Number(word(message, 8, 4)),
        destinationCaller: word(message, 108),
        mintRecipient: word(message, 184),
        amount: word(message, 216),
        feeExecuted: word(message, 312),
        hookWord: word(message, 376),
    };
}
export function hexBytes(text) {
    if (!/^0x([0-9a-fA-F]{2})*$/.test(text))
        throw new Error("not hex bytes");
    return Uint8Array.from(text.slice(2).match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}
/** Serde of a Cairo `ByteArray`: full 31-byte words, then the pending word and its length. */
export function byteArrayFelts(bytes) {
    const full = Math.floor(bytes.length / 31);
    const out = [BigInt(full)];
    for (let i = 0; i < full; i++)
        out.push(word(bytes, i * 31, 31));
    const rest = bytes.length - full * 31;
    out.push(rest ? word(bytes, full * 31, rest) : 0n, BigInt(rest));
    return out;
}
/**
 * Finds the vault's transfer in an EVM burn transaction, attested by Circle, and builds its claim.
 * Refuses a message that does not mint to the inbound adapter, for it alone, with one of the
 * vault's commitments (`nonce`, or any of the `NONCES` when not given).
 */
export async function bridgeInClaim(request) {
    const chain = cctpChain(request.chain);
    if (!/^0x[0-9a-fA-F]{64}$/.test(request.transaction))
        throw new Error("not a transaction hash (0x and 64 hex digits)");
    const inbound = protocolById("SN_MAIN", "bridge-in").adapter;
    const response = (await getJson(request.fetch ?? fetch, "Circle", `${PRIVACY_BRIDGE.IRIS}/v2/messages/${chain.domain}?transactionHash=${request.transaction}`));
    const nonces = request.nonce === undefined ? Array.from({ length: PRIVACY_BRIDGE.NONCES }, (_, i) => BigInt(i)) : [request.nonce];
    const commitments = new Map(nonces.map((n) => [inboundCommitment(request.vault, request.viewingKey, chain.domain, n), n]));
    let pending = false;
    for (const entry of response.messages ?? []) {
        if (!entry.message || !/^0x([0-9a-fA-F]{2})+$/.test(entry.message))
            continue;
        const bytes = hexBytes(entry.message);
        let parsed;
        try {
            parsed = parseCctpMessage(bytes);
        }
        catch {
            continue;
        }
        const nonce = commitments.get(parsed.hookWord);
        if (nonce === undefined ||
            parsed.sourceDomain !== chain.domain ||
            parsed.destinationDomain !== PRIVACY_BRIDGE.STARKNET_DOMAIN ||
            parsed.destinationCaller !== inbound ||
            parsed.mintRecipient !== inbound) {
            continue;
        }
        if (entry.status !== "complete" || !entry.attestation || !/^0x([0-9a-fA-F]{2})+$/.test(entry.attestation)) {
            pending = true;
            continue;
        }
        const message = byteArrayFelts(bytes);
        const attestation = byteArrayFelts(hexBytes(entry.attestation));
        return {
            kind: "inflow",
            chain: chain.name,
            nonce,
            minted: parsed.amount - parsed.feeExecuted,
            protocol: inbound,
            token: MAINNET.USDC,
            computeData: [PRIVACY_BRIDGE.RETURN_TAG, BigInt(chain.domain), nonce],
            invokeData: (noteId) => [noteId, ...message, ...attestation],
        };
    }
    if (pending)
        throw new Error("Circle has not attested this transfer yet; claim again in a few minutes");
    throw new Error("this transaction holds no transfer to this vault through the Privacy Bridge");
}
// ------------------------------------------------------------------------------------------------
// Any other adapter: its `privacy_invoke` calldata as felts, `NOTE_ID` where the vault's open note
// id goes (the STRK20 SDK creates the note while building the transaction).
export const NOTE_ID_PLACEHOLDER = "NOTE_ID";
/** Parses felts separated by commas or spaces, with `NOTE_ID` exactly once. */
export function parseAdapterCalldata(text) {
    const words = text.split(/[\s,]+/).filter(Boolean);
    if (words.filter((w) => w === NOTE_ID_PLACEHOLDER).length !== 1) {
        throw new Error(`the calldata must name the vault's open note exactly once, as ${NOTE_ID_PLACEHOLDER}`);
    }
    const felts = words.map((w) => {
        if (w === NOTE_ID_PLACEHOLDER)
            return undefined;
        if (!/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(w) || BigInt(w) >= FELT_PRIME)
            throw new Error(`not a felt: ${w.slice(0, 80)}`);
        return BigInt(w);
    });
    return (noteId) => felts.map((f) => f ?? noteId);
}

