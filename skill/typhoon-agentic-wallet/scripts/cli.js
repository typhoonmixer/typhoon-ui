// `typhoon-agent` — the command line the Typhoon skill drives.
//
//   typhoon-agent status
//   typhoon-agent limits         (the guardrails, decrypted, and what is left of them now)
//   typhoon-agent protocols      (the DeFi protocols known on this chain, and which the owner allows)
//   typhoon-agent transfer --token <addr> --to <addr | name> --amount <base units>
//   typhoon-agent withdraw --token <addr> --to <addr | name> --amount <base units>
//   typhoon-agent swap --via avnu|ekubo --token-in <addr> --token-out <addr> --amount <base units>
//                      [--slippage-bps <n>] [--min-out <base units>]
//   typhoon-agent stake --via endur --amount <base units STRK> [--slippage-bps <n>] [--min-out <base units>]
//   typhoon-agent lend --token <addr> --amount <base units> [--slippage-bps <n>] [--min-out <base units>]
//   typhoon-agent unlend --token <addr or its Vesu vToken> --shares <base units of the vToken>
//   typhoon-agent interact --adapter <addr> --token-in <addr> --amount <base units> --token-out <addr>
//                          --min-out <base units> --calldata <felts, NOTE_ID where the open note goes>
//   typhoon-agent bridge-out --chain <name> --to <EVM addr> --amount <USDC base units> [--fast] [--max-fee <n>]
//   typhoon-agent bridge-release --note <id> --chain <name> --to <EVM addr> --amount <n> --max-fee <n> [--fast]
//   typhoon-agent bridge-in --chain <name> [--amount <USDC base units>] [--fast] [--nonce <n>]
//   typhoon-agent claim --chain <name> --tx <burn transaction hash> [--nonce <n>]
//   typhoon-agent shadow-account --app <name> [--nonce <n>] [--token <addr>]...
//   typhoon-agent shadow-fund --app <name> [--nonce <n>] --token <addr> --amount <base units>
//   typhoon-agent shadow-call --app <name> [--nonce <n>] [--calls <JSON>] [--collect <token>[:all|:diff|:<amount>]]...
//   typhoon-agent troves vaults | position --vault <addr> | deposit --vault <addr> (--amount <n> | --amount0 <n> [--amount1 <n>])
//                       | withdraw --vault <addr> [--shares <n>] | claim --vault <addr> [--id <n>]...
//   typhoon-agent opus troves | open --token <addr> --amount <n> --borrow <CASH> [--max-forge-fee <wad>]
//                     | deposit|withdraw --trove <id> --token <addr> --amount <n> | borrow --trove <id> --amount <CASH>
//                     | repay --trove <id> --amount <CASH> | close --trove <id>
//   typhoon-agent supervega markets | buy --manager <addr> --amount <n> --max-price <n>
//                          | exercise --option <addr> --amount <n> --min-payout <n> | claim --option <addr>
//   typhoon-agent arcx markets | orders | buy|sell --market <id> --price <steps> --lots <n> [--now] | cancel --order <id>
//   typhoon-agent offmarket fund --to <OFFMARKET deposit address> --amount <USDC base units> | return [--amount <n>] | claim --tx <hash>
//   (every troves/opus/supervega/arcx command also takes --nonce <n>: another shadow account of the same app)
//   typhoon-agent wallets | approvals | shop check | card buy|show|list|balance|record|cancel | orders
//                 | giftcard | reloadable | subscriptions check | payout | payout-status | payout-recipients
//                 | pay-bill | bank-recipients | push | laso-link | ledger | profile
//   (real-world payments through Laso, ./shop.js: prepaid cards, gift cards, subscriptions and payouts,
//   each service paid from its own wallet on Base, which a bridge out from the vault funds just in
//   time, under the owner's rules for that service and, when they ask for it, their approval)
//
// Every command prints one JSON object: { ok: true, ... } or { ok: false, code, reason, final }.
// Configuration comes from the environment (see `skill/typhoon-agentic-wallet/SKILL.md`). Keys are never
// printed: everything printed is first scrubbed of every form of every key (./redact.ts), errors
// from dependencies included, and of the API-key parts of the service URLs. The node's URL
// reaches the prover in its environment, never on its command line, which every local user can
// read.
// The agent can read its guardrails (`limits`) but cannot change or get around them: a payment is
// either proven and settled, or refused with the rule it broke, by the same checks run before
// proving or by the guardrails derive inside the proof.
// `transfer`/`withdraw`/`swap`/`stake`/`interact` print ok only once the settle transaction
// succeeded on-chain. A settle that was sent but whose result could not be read prints code
// UNCONFIRMED with its hash: it may still go through, so it is final (paying again could pay twice).
//
// Swaps, stakes and loans (contract interactions, ./protocols.ts). The input leaves the vault for
// the protocol's STRK20 adapter and the output comes back into the vault's open note, in the same
// transaction as the guardrails' check; the settle reverts if less than the minimum comes back.
//
// The Privacy Bridge (USDC to and from Ethereum, Base, Arbitrum, Optimism, Polygon, over Circle's
// CCTP). `bridge-out` runs two transactions: the first, under the guardrails (withdrawals allowed,
// the EVM recipient listed, the amount counted), reserves the amount in a note of the vault's for
// exactly that transfer; the second sends it. If the second fails, the funds stay reserved in the
// vault and the output carries the `bridge-release` command that sends them. `bridge-in` prints
// the call to make on the EVM chain to send USDC to the vault (nothing is sent); once Circle
// attests that transfer, `claim` brings it into the vault.
//
// Shadow accounts (StarkWare's Shadow Accounts, ./shadow.ts): an account of the vault's own per app
// name and number, for the Starknet apps that have no STRK20 adapter. `shadow-fund` moves money
// into it under the guardrails (Shadow Accounts listed, the amount counted); `shadow-call` makes
// calls from it and brings tokens back into the vault's notes. What the calls do is not checked:
// the bound is what the limits let the agent move there.
// Apps (./apps.ts): Troves, Opus, SuperVega and ArcX have commands of their own, each built from
// the app's contracts on-chain and run from the vault's shadow account for that app: the command
// moves any shortfall of what the calls need there first (a `shadow-fund`, under the guardrails),
// then makes the calls and brings the app's payouts back into the vault's notes (a `shadow-call`).
// OFFMARKET (Polymarket) is the Privacy Bridge to and from Polygon: `offmarket fund|return|claim`
// are `bridge-out|bridge-in|claim --chain polygon`.
// Which prover proves what. Only a private `transfer` to an address already registered in the
// STRK20 pool is proven on this machine, by the skill's `typhoon-prover` (next to this script, run
// only if its SHA-256 is the pinned one). Every other transaction (register, withdraw, swaps,
// stakes, loans, claims, both halves of a bridge out, moves into and calls from a shadow account)
// is sent unproven to Typhoon's paymaster, which has it proven and screened by the Starknet
// Foundation's prover through Starkscan, with its own key (./paymaster-prover.js). A paymaster that
// does not prove, or has too few proofs left today, refuses it before anything moves
// (TY_SCREENING_UNAVAILABLE, STARKSCAN_BUDGET). Two settings, only ever set by a human, change
// this: TYPHOON_PROVER_URL (a hosted STRK20 prover, for every transaction) and
// TYPHOON_SCREENING_URL (a STRK20 proof interceptor run with screening credentials: this machine
// then proves the other transactions too, and asks it for their screening).
//
// Where the vault's viewing key goes. A transfer inside the pool keeps it on this machine, and the
// vault's notes are found by reading the STRK20 pool's views from TYPHOON_RPC_URL. A proof request
// carries the key, so whoever proves can read the vault's whole history, for good: the paymaster
// (TYPHOON_PAYMASTER_URL), Starkscan and the prover behind it, for every other transaction; or
// TYPHOON_PROVER_URL, or TYPHOON_SCREENING_URL unless it runs on this machine, when set.
// TYPHOON_DISCOVERY_URL (a STRK20 discovery service) is sent the key to find notes.
import { accessSync, chmodSync, constants as fsConstants, existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Contract, shortString } from "starknet";
import { rpcProvider } from "./rpc.js";
import { OwnChannelMissingError, OwnChannelUnconfirmedError, TyphoonAgent, createAgentPrivateTransfers, staleInputsFrom, } from "./agent.js";
import { getAgentFee, getPoolPublicKey, poolScreeningRefusalFrom } from "./chain.js";
import { TyphoonError, typhoonErrorFrom } from "./guardrails.js";
import { limitsReport } from "./limits.js";
import { LocalProofProvider, sha256File } from "./local-prover.js";
import { MAINNET, PRIVACY_BRIDGE, avnuSwap, bridgeInClaim, bridgeInInstructions, bridgeOut, cctpChain, cctpMaxFee, ekuboSwap, endurStake, evmAddress, parseAdapterCalldata, protocolById, protocolsFor, vesuLend, vesuUnlend, } from "./protocols.js";
import { PROVER_FILES, PROVER_SHA256, proverPlatform } from "./prover-pins.js";
import { redact, redactCardNumbers, redactTokens, secretForms, urlSecretForms, withoutCardData } from "./redact.js";
import { arcxCancel, arcxLimitOrder, arcxMarketOrder, arcxMarkets, arcxOpenOrders, opusBorrow, opusClose, opusDeposit, opusOpen, opusRepay, opusTroves, opusWithdraw, supervegaBuy, supervegaClaim, supervegaExercise, supervegaMarkets, trovesClaim, trovesDeposit, trovesPosition, trovesStrategies, trovesVault, trovesWithdraw, } from "./apps.js";
import { appNameFelt, parseCollect, parseShadowCalls, shadowAccountState, vaultShadowAccount } from "./shadow.js";
import { PaymasterProofProvider, ScreenedProofError } from "./paymaster-prover.js";
import { Paymaster, ProofRejectedError, TransactionUnconfirmedError } from "./submitter.js";
import { SHOP_COMMANDS, shopCommand } from "./shop.js";
import { evmAddressOf, lasoSeedOf, serviceWalletKey } from "./evm.js";
import { SERVICES } from "./services.js";
import { LasoError } from "./laso.js";
import { homedir } from "node:os";
import { join } from "node:path";
const SKILL_VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
/** The agent's secrets: scrubbed from everything printed, never echoed in an error. */
const SECRETS = ["TYPHOON_VIEWING_KEY", "TYPHOON_AGENT_KEY", "TYPHOON_LASO_SEED"];
/** Service URLs, which often carry an API key: their credential parts are scrubbed too. */
const SERVICE_URLS = ["TYPHOON_RPC_URL", "TYPHOON_PROVER_URL", "TYPHOON_DISCOVERY_URL", "TYPHOON_SCREENING_URL", "TYPHOON_PAYMASTER_URL", "TYPHOON_BASE_RPC_URL"];
const REDACT = [
    ...new Set([...secretForms(SECRETS.map((name) => process.env[name])), ...urlSecretForms(SERVICE_URLS.map((name) => process.env[name]))]),
].sort((a, b) => b.length - a.length);
function env(name, required = true) {
    const value = process.env[name];
    if (!value && required)
        throw new Error(`missing environment variable ${name}`);
    return value ?? "";
}
/** A key from the environment: a hex (0x...) or decimal number, refused without quoting it. */
function secret(name, required = true) {
    const value = env(name, required).trim();
    if (value && !/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(value)) {
        throw new Error(`${name} is not a hex (0x...) or decimal number`);
    }
    return value;
}
function flag(args, name) {
    const value = optionalFlag(args, name);
    if (value === undefined)
        throw new Error(`missing --${name}`);
    return value;
}
function optionalFlag(args, name) {
    const i = args.indexOf(`--${name}`);
    if (i < 0)
        return undefined;
    if (i + 1 >= args.length)
        throw new Error(`missing a value for --${name}`);
    return args[i + 1];
}
/** A whole number of base units, written in decimal or hex. */
function amountFlag(args, name) {
    const value = flag(args, name);
    if (!/^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value))
        throw new Error(`--${name} must be a whole number of base units`);
    return BigInt(value);
}
function optionalAmountFlag(args, name) {
    return optionalFlag(args, name) === undefined ? undefined : amountFlag(args, name);
}
function hasFlag(args, name) {
    return args.includes(`--${name}`);
}
/** Every value of a flag that may be given more than once. */
function allFlags(args, name) {
    const values = [];
    args.forEach((arg, i) => {
        if (arg !== `--${name}`)
            return;
        if (i + 1 >= args.length)
            throw new Error(`missing a value for --${name}`);
        values.push(args[i + 1]);
    });
    return values;
}
/** The vault's shadow account the flags name: `--app <name>`, `--nonce <n>` (default 0). */
function shadowFlags(args, chainId) {
    const anonymizer = protocolById(chainId, "shadow").adapter;
    const app = flag(args, "app");
    const nonce = optionalAmountFlag(args, "nonce") ?? 0n;
    if (nonce >= 1n << 64n)
        throw new Error("--nonce must be below 2^64");
    return { anonymizer, app, dappName: appNameFelt(app), nonce };
}
function optionalBpsFlag(args, name) {
    const value = optionalFlag(args, name);
    if (value === undefined)
        return undefined;
    if (!/^[0-9]{1,4}$/.test(value))
        throw new Error(`--${name} must be a whole number of basis points`);
    return Number(value);
}
/** The STRK20 SDK, once loaded (an optional peer dependency: only needed to move funds). */
let strk20Loaded;
async function loadStrk20() {
    strk20Loaded ??= (await import("@starkware-libs/starknet-privacy-sdk"));
    return strk20Loaded;
}
/**
 * The skill's own prover: this OS's build (PROVER_FILES, e.g. typhoon-prover-macos-arm64), which
 * `install` downloads next to this script; run only if its SHA-256 is the one pinned in
 * prover-pins.js (a swapped or damaged binary is refused, and never made executable). Another binary needs TYPHOON_PROVER_BINARY and its SHA-256 in
 * TYPHOON_PROVER_SHA256. It reads the block's state from TYPHOON_RPC_URL.
 */
/** A STRK20 screening service the local prover asks (TYPHOON_SCREENING_URL); none by default. */
function screeningServiceUrl() {
    return env("TYPHOON_SCREENING_URL", false) || undefined;
}
function localProver(strk20, chainId, screeningUrl) {
    const platform = proverPlatform();
    const custom = env("TYPHOON_PROVER_BINARY", false);
    const file = PROVER_FILES[platform];
    if (!custom && !file) {
        throw new Error(`no local prover is built for ${platform}; set TYPHOON_PROVER_URL to a STRK20 proving service`);
    }
    const binary = custom || fileURLToPath(new URL(`./${file}`, import.meta.url));
    if (!existsSync(binary)) {
        throw new Error(`no local prover for ${platform} (${binary}): run \`node scripts/typhoon-agent.mjs install\`, or set TYPHOON_PROVER_URL to a STRK20 proving service`);
    }
    const pinned = (custom ? env("TYPHOON_PROVER_SHA256", false) : PROVER_SHA256[platform])?.toLowerCase().replace(/^0x/, "");
    if (!pinned) {
        throw new TyphoonError("TY_PROVER_UNVERIFIED", custom ? "TYPHOON_PROVER_BINARY needs TYPHOON_PROVER_SHA256, its SHA-256" : `no SHA-256 is pinned for ${platform}`);
    }
    const actual = sha256File(binary);
    if (actual !== pinned)
        throw new TyphoonError("TY_PROVER_UNVERIFIED", `${binary} has SHA-256 ${actual}, expected ${pinned}`);
    // A skill downloaded file by file (curl) loses the executable bit.
    try {
        accessSync(binary, fsConstants.X_OK);
    }
    catch {
        chmodSync(binary, statSync(binary).mode | 0o755);
    }
    return new LocalProofProvider({
        binary,
        rpcUrl: env("TYPHOON_RPC_URL"),
        chainId,
        // Only for the proof invocation's default details, which it computes without the network. The
        // STRK20 SDK signs with this chain id, so it takes the felt (0x534e5f…), not the name the
        // prover's --chain-id takes.
        defaults: new strk20.ProvingServiceProofProvider("http://localhost", chainIdFelt(chainId)),
        ProvingServiceError: strk20.ProvingServiceError,
        screeningUrl,
    });
}
/**
 * Typhoon's paymaster, for every transaction but a transfer inside the pool: it is sent the
 * unproven transaction and has it proven and screened remotely (POST /prove). Its Starkscan key and budget stay with it.
 */
function paymasterProver(strk20, chainId) {
    return new PaymasterProofProvider({
        paymasterUrl: env("TYPHOON_PAYMASTER_URL"),
        defaults: new strk20.ProvingServiceProofProvider("http://localhost", chainIdFelt(chainId)),
        ProvingServiceError: strk20.ProvingServiceError,
    });
}
/**
 * The prover of one transaction. Only a transfer to an address already in the STRK20 pool
 * (`inPool`) is proven on this machine; anything else goes to the paymaster, unless a human set a
 * hosted prover or a screening service.
 */
function proverFor(strk20, chainId, inPool) {
    const hosted = env("TYPHOON_PROVER_URL", false);
    if (hosted)
        return { url: hosted, chainId: chainIdFelt(chainId) };
    if (inPool)
        return localProver(strk20, chainId);
    return provenByPaymaster() ? paymasterProver(strk20, chainId) : localProver(strk20, chainId, screeningServiceUrl());
}
/** Whether the paymaster proves what is not a transfer inside the pool: no hosted prover and no screening service set. */
function provenByPaymaster() {
    return !env("TYPHOON_PROVER_URL", false) && !screeningServiceUrl();
}
/**
 * Where the STRK20 SDK finds the vault's notes and channels. By default the pool's own views, read
 * from TYPHOON_RPC_URL as of the proving block (so it never picks a note the proof cannot see
 * yet): the viewing key stays here, and the node only sees which note and channel ids are read.
 * TYPHOON_DISCOVERY_URL opts in to a STRK20 discovery service, which is sent the viewing key.
 */
async function discoveryProvider(pool, provingBlock) {
    const indexer = env("TYPHOON_DISCOVERY_URL", false);
    if (indexer)
        return { url: indexer };
    const [{ ContractDiscoveryProvider }, { PrivacyPoolABI }] = (await Promise.all([
        import("@starkware-libs/starknet-privacy-sdk/testing"),
        import("@starkware-libs/starknet-privacy-sdk/abi"),
    ]));
    const atProvingBlock = rpcProvider(env("TYPHOON_RPC_URL"), { blockIdentifier: Number(provingBlock) });
    const contract = new Contract({ abi: PrivacyPoolABI, address: pool, providerOrAccount: atProvingBlock }).typedv2(PrivacyPoolABI);
    // At most 4 reads at once, each retried (discovery otherwise sends one read per note at once,
    // which a public node answers with rate-limit errors). The SDK's limiter wraps the pool in a
    // Proxy, which may not return anything but a non-configurable property's own value: starknet.js
    // defines the views that way, so it wraps an object that inherits them instead.
    return new ContractDiscoveryProvider(Object.create(contract), { rateLimit: { concurrency: 4 } });
}
/** The services the configuration sends the vault's viewing key to (none by default). */
function viewingKeySharedWith() {
    const shared = ["TYPHOON_PROVER_URL", "TYPHOON_DISCOVERY_URL"].filter((name) => env(name, false));
    // Asked only by the local prover (a hosted prover screens itself), and sent the transaction.
    const screening = env("TYPHOON_SCREENING_URL", false);
    if (screening && !env("TYPHOON_PROVER_URL", false) && !isLoopback(screening))
        shared.push("TYPHOON_SCREENING_URL");
    // Sent every transaction but a transfer inside the pool, unproven, which it has proven by
    // Starkscan's STRK20 prover relay.
    if (provenByPaymaster())
        shared.push("TYPHOON_PAYMASTER_URL");
    return shared;
}
function isLoopback(url) {
    try {
        const host = new URL(url).hostname;
        return host === "localhost" || host === "[::1]" || host === "::1" || /^127\./.test(host);
    }
    catch {
        return false;
    }
}
/**
 * Prints a command's answer, scrubbed. What a real-world payment command prints is also scrubbed of
 * card data (numbers, CVVs, gift card codes) unless the command exists to show it (`reveal`: `card
 * show`, `giftcard show`), and Laso's bearer tokens never print.
 */
function print(value, opts = {}) {
    // The vault's own channel had to be opened first (`TyphoonAgent.openOwnChannel`): say what it was.
    const opened = wiredAgent?.ownChannelTransaction;
    if (opened)
        value = { ...value, ownChannel: { transactionHash: opened, paid: "nobody", why: "a first payment would have shown that your vault made it, so your vault's own private channel was opened before it, in a separate transaction. It took one more Typhoon fee and counts as one of your transactions. It happens once" } };
    const scrubbed = opts.laso && !opts.reveal ? withoutCardData(value) : value;
    let text = JSON.stringify(scrubbed, (_k, v) => (typeof v === "bigint" ? `0x${v.toString(16)}` : v), 2);
    if (opts.laso && !opts.reveal)
        text = redactCardNumbers(text);
    console.log(redactTokens(redact(text, REDACT)));
}
/**
 * The chain the node serves. With TYPHOON_CHAIN_ID set, they must agree: a vault's signatures
 * and proofs are for one chain only.
 */
/** The chain id as the felt the STRK20 SDK signs with ("SN_SEPOLIA" → "0x534e5f5345504f4c4941"). */
function chainIdFelt(chainId) {
    return shortString.encodeShortString(chainId);
}
async function chainIdOf(provider) {
    const served = shortString.decodeShortString(await provider.getChainId());
    const configured = env("TYPHOON_CHAIN_ID", false);
    if (configured && configured !== served) {
        throw new TyphoonError("TY_WRONG_CHAIN", `TYPHOON_CHAIN_ID is ${configured}; TYPHOON_RPC_URL serves ${served}`);
    }
    return configured || served;
}
async function agentFromEnv() {
    const provider = rpcProvider(env("TYPHOON_RPC_URL"));
    const viewingKey = secret("TYPHOON_VIEWING_KEY");
    const agentPrivateKey = secret("TYPHOON_AGENT_KEY");
    const chainId = await chainIdOf(provider);
    const agent = new TyphoonAgent({
        provider,
        registry: env("TYPHOON_REGISTRY"),
        vault: env("TYPHOON_VAULT"),
        pool: env("TYPHOON_POOL"),
        viewingKey,
        agentPrivateKey,
        chainId,
        // For the owner's approval links (a buy the trading rules hold back).
        appUrl: env("TYPHOON_APP_URL", false) || undefined,
    });
    return { agent, provider, chainId };
}
/** Typhoon's paymaster: it sends every agent transaction and pays its gas. */
function paymaster() {
    return new Paymaster(env("TYPHOON_PAYMASTER_URL"));
}
/**
 * Refuses, before anything moves, a command whose `count` proofs the paymaster cannot make: it does
 * not prove, or has fewer left today. A paymaster that does not answer here is asked again by the
 * proof itself. Nothing to check when a human set another prover.
 */
async function remoteProofsAvailable(count) {
    if (count === 0 || !provenByPaymaster())
        return;
    const health = await paymaster().health().catch(() => undefined);
    if (!health)
        return;
    if (health.proving !== true)
        throw new TyphoonError("TY_SCREENING_UNAVAILABLE");
    if (health.proofsLeftToday !== undefined && Number(health.proofsLeftToday) < count) {
        throw new ScreenedProofError("STARKSCAN_BUDGET", `this needs ${count} screened proof${count > 1 ? "s" : ""} and Typhoon's paymaster has ${health.proofsLeftToday} left today (they renew at 00:00 UTC); nothing was sent`);
    }
}
/** The swap, stake, loan or other contract interaction the command asks for, quoted. */
async function interactionOf(command, args, provider, chainId) {
    const quote = { slippageBps: optionalBpsFlag(args, "slippage-bps"), minOut: optionalAmountFlag(args, "min-out") };
    if (command === "lend" || command === "unlend") {
        protocolById(chainId, "vesu");
        return command === "lend"
            ? vesuLend(provider, flag(args, "token"), amountFlag(args, "amount"), { ...quote, chainId })
            : vesuUnlend(provider, flag(args, "token"), amountFlag(args, "shares"), { minOut: quote.minOut, chainId });
    }
    if (command === "interact") {
        return {
            kind: "interact",
            adapter: flag(args, "adapter"),
            tokenIn: flag(args, "token-in"),
            amountIn: amountFlag(args, "amount"),
            tokenOut: flag(args, "token-out"),
            minOut: amountFlag(args, "min-out"),
            calldata: parseAdapterCalldata(flag(args, "calldata")),
        };
    }
    const via = flag(args, "via");
    const protocol = protocolById(chainId, via);
    if (command === "stake") {
        if (protocol.id !== "endur")
            throw new Error(`${protocol.name} is not a staking protocol`);
        return endurStake(provider, amountFlag(args, "amount"), quote);
    }
    if (protocol.id !== "avnu" && protocol.id !== "ekubo")
        throw new Error(`${protocol.name} is not a swap protocol (swaps: avnu, ekubo)`);
    const swap = { tokenIn: flag(args, "token-in"), amountIn: amountFlag(args, "amount"), tokenOut: flag(args, "token-out") };
    return protocol.id === "avnu" ? avnuSwap(swap, quote) : ekuboSwap(swap, { ...quote, chainId, provider });
}
/**
 * The STRK20 SDK wired to the vault at one proving block, the paymaster, and the SDK's `Open`
 * marker: what every agent transaction is built, proven and sent with. `inPool`: it is a transfer
 * inside the pool (see `proverFor`).
 */
let wiredAgent;
async function wire(agent, provider, chainId, { inPool = false, at } = {}) {
    wiredAgent = agent;
    const strk20 = await loadStrk20();
    const provingProvider = proverFor(strk20, chainId, inPool);
    // One proving block for the notes the SDK picks and for the proof, at which every agent
    // transaction settled so far is visible (a payment right after another waits a few blocks).
    const status = at ?? (await agent.settledStatus());
    const pool = env("TYPHOON_POOL");
    const privateTransfers = createAgentPrivateTransfers(strk20.createPrivateTransfers, agent, {
        viewingKey: secret("TYPHOON_VIEWING_KEY"),
        pool,
        provingProvider,
        discoveryProvider: await discoveryProvider(pool, status.provingBlock),
    });
    return {
        privateTransfers: privateTransfers,
        paymaster: paymaster(),
        status,
        open: strk20.Open,
        // A note spent by a move the proving block does not see yet (a shadow call, a claim, a
        // release, the owner's own transaction), or the vault's own channel just opened: the agent
        // waits for it, then wires again here.
        rewire: () => wire(agent, provider, chainId, { inPool }),
    };
}
/**
 * Proves and settles one payment, contract interaction or bridge out's reservation; resolves once
 * the settle transaction succeeded on-chain.
 */
async function settle(agent, provider, chainId, intent) {
    return agent.execute(intent, await wire(agent, provider, chainId, { inPool: intent.kind === "transfer" }));
}
/**
 * The vault's status once the proving block has reached `block` (the STRK20 SDK finds a note only
 * from the block that created it): Starknet makes a block every few seconds; it waits at most 10
 * minutes.
 */
async function statusFrom(agent, block) {
    const deadline = Date.now() + 10 * 60_000;
    while ((await agent.provingBlock()) < block) {
        if (Date.now() > deadline)
            throw new Error(`the chain did not reach block ${block + 10n} in 10 minutes`);
        await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
    return agent.status();
}
/**
 * Waits (at most 10 minutes) until the proving block has the vault: a proof is made a few blocks
 * behind the latest, so right after the vault was created it cannot see it yet.
 */
async function vaultAtProvingBlock(agent, provider) {
    const deadline = Date.now() + 10 * 60_000;
    for (;;) {
        try {
            await provider.getClassHashAt(env("TYPHOON_VAULT"), Number(await agent.provingBlock()));
            return;
        }
        catch {
            if (Date.now() > deadline)
                throw new Error("the vault is not visible at the proving block after 10 minutes");
            await new Promise((resolve) => setTimeout(resolve, 5_000));
        }
    }
}
/** Sends a reserved bridge out (the second transaction). */
async function release(agent, provider, chainId, reservation, after = 0n) {
    const status = await statusFrom(agent, after);
    return agent.release(reservation, await wire(agent, provider, chainId, { at: status }));
}
/** The bridge out the flags describe, as reserved. */
function reservedBridge(args, chainId) {
    const chain = cctpChain(flag(args, "chain"));
    return {
        noteId: amountFlag(args, "note"),
        bridge: {
            adapter: protocolById(chainId, "bridge-out").adapter,
            token: MAINNET.USDC,
            amount: amountFlag(args, "amount"),
            mintRecipient: evmAddress(flag(args, "to")),
            maxFee: amountFlag(args, "max-fee"),
            minFinalityThreshold: hasFlag(args, "fast") ? 1000n : 2000n,
            destinationDomain: BigInt(chain.domain),
            noteId: amountFlag(args, "note"),
        },
    };
}
/** The command that sends a reserved bridge out, for the agent to run again. */
function releaseCommand(reservation, chain) {
    const b = reservation.bridge;
    return [
        "typhoon-agent bridge-release",
        `--note 0x${reservation.noteId.toString(16)}`,
        `--chain ${chain}`,
        `--to 0x${b.mintRecipient.toString(16).padStart(40, "0")}`,
        `--amount ${b.amount}`,
        `--max-fee ${b.maxFee}`,
        ...(b.minFinalityThreshold === 1000n ? ["--fast"] : []),
    ].join(" ");
}
/**
 * A bridge out (`bridge-out`): reserves the amount under the guardrails, then sends it. Returns what
 * it did; if the reservation settled but the sending failed, the error carries `bridge` (what was
 * reserved, the `bridge-release` command, and the reservation itself) and the funds stay reserved.
 */
async function sendBridgeOut(agent, provider, chainId, request) {
    protocolById(chainId, "bridge-out");
    const intent = await bridgeOut(request);
    // Refused here if the guardrails refuse it (protocol, withdrawals, recipient, limits).
    await agent.checkGuardrails(agent.plan(await agent.status(), intent));
    // Two proofs: the reservation, and the release that sends it.
    await remoteProofsAvailable(2);
    const reserved = await settle(agent, provider, chainId, intent);
    const reservation = agent.reservationOf(reserved.plan);
    const summary = {
        chain: intent.chain,
        to: `0x${intent.mintRecipient.toString(16).padStart(40, "0")}`,
        amount: intent.amount.toString(),
        maxFee: intent.maxFee.toString(),
        reserveTransaction: reserved.transactionHash,
    };
    try {
        const receipt = await provider.getTransactionReceipt(reserved.transactionHash);
        const block = BigInt(receipt.block_number ?? 0);
        const { transactionHash } = await release(agent, provider, chainId, reservation, block);
        return { ...summary, transactionHash };
    }
    catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
            bridge: { ...summary, reserved: true, money: `$${usdcDollars(intent.amount)} is reserved in the vault for this transfer (reserveTransaction succeeded). It has not left the vault. Never start another bridge-out for it: once the cause is fixed, retry sends this same reservation.`, retry: releaseCommand(reservation, intent.chain), reservation },
        });
    }
}
/** A reservation as an order file keeps it (numbers as strings), back to what `release` takes. */
function reservationFrom(saved) {
    const b = saved.bridge;
    return {
        noteId: BigInt(saved.noteId),
        bridge: {
            adapter: BigInt(b.adapter),
            token: BigInt(b.token),
            amount: BigInt(b.amount),
            mintRecipient: BigInt(b.mintRecipient),
            maxFee: BigInt(b.maxFee),
            minFinalityThreshold: BigInt(b.minFinalityThreshold),
            destinationDomain: BigInt(b.destinationDomain),
            noteId: BigInt(b.noteId),
        },
    };
}
/** The Starknet side, opened only when a real-world payment command must bridge. */
let starknetOpened;
const starknet = () => (starknetOpened ??= agentFromEnv());
/**
 * What bridging so that at least `needed` (base units) arrives on Base takes: the amount A with
 * A - Circle's fee cap for A >= needed, sent fast (seconds) with Circle's forwarding (no ETH needed
 * on Base). The guardrails derive counts A.
 */
async function bridgePlan(needed) {
    const route = { source: PRIVACY_BRIDGE.STARKNET_DOMAIN, destination: cctpChain("base").domain, forward: true };
    let amount = needed;
    let maxFee = 0n;
    for (let i = 0; i < 5; i++) {
        maxFee = await cctpMaxFee(route, amount, PRIVACY_BRIDGE.FAST);
        if (amount - maxFee >= needed)
            return { amount, maxFee };
        amount = needed + maxFee;
    }
    throw new Error("Circle's fee quote kept moving; try again");
}
const usdcDollars = (units) => `${units / 1000000n}.${((units % 1000000n) / 10000n).toString().padStart(2, "0")}`;
/**
 * Bridges USDC to a service's wallet on Base so that at least `needed` arrives, never more than
 * `cap` (what the owner lets this purchase bridge: their approval, or what the agent may spend on
 * its own).
 */
async function fundWallet(needed, wallet, cap) {
    const { agent, provider, chainId } = await starknet();
    if (chainId !== "SN_MAIN")
        throw new Error(`real-world payments are on Starknet mainnet; TYPHOON_RPC_URL serves ${chainId}`);
    const { amount, maxFee } = await bridgePlan(needed);
    if (cap !== undefined && amount > cap)
        throw new LasoError("BRIDGE_ABOVE_APPROVAL", `Circle's fee rose: bridging $${usdcDollars(amount)} is above the $${usdcDollars(cap)} this purchase may bridge. Cancel the order (typhoon-agent card cancel --order <id>) and start it again`, { final: true, charged: false });
    return sendBridgeOut(agent, provider, chainId, { chain: "base", to: wallet, amount, fast: true, maxFee });
}
/** The owner's real-world services and shopping profile, decrypted (any chain). */
async function realWorld() {
    const { agent } = await starknet();
    return agent.realWorld();
}
/** The owner's approvals for a service's wallet, as the derive sees them. */
async function purchaseApprovals(rule, value, intentHash) {
    const { agent } = await starknet();
    return agent.purchaseApproval(rule, value, undefined, intentHash);
}
/** Sends a bridge out an order reserved earlier (its saved reservation). */
async function releaseReservation(saved) {
    const { agent, provider, chainId } = await starknet();
    const reservation = reservationFrom(saved);
    const { transactionHash } = await release(agent, provider, chainId, reservation);
    return { transactionHash, amount: reservation.bridge.amount.toString(), maxFee: reservation.bridge.maxFee.toString() };
}
/** The agent's private config folder (orders, ledger, Laso sign-in): typhoon-agent.mjs sets it. */
function configDir() {
    if (process.env.TYPHOON_CONFIG_DIR)
        return process.env.TYPHOON_CONFIG_DIR;
    if (process.env.TYPHOON_HOME)
        return process.env.TYPHOON_HOME;
    return join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "typhoon-agentic-wallet");
}
/** The agent's wallets on Base, one per real-world service: a Starknet payment must never go to one of those numbers. */
function serviceWalletNumbers() {
    const text = env("TYPHOON_LASO_SEED", false);
    if (!text)
        return new Set();
    try {
        const seed = lasoSeedOf(text);
        return new Set(SERVICES.map((s) => BigInt(evmAddressOf(serviceWalletKey(seed, s.kind)))));
    }
    catch {
        return new Set();
    }
}
/** OFFMARKET (Polymarket): its STRK20 contracts are the Privacy Bridge's, to and from Polygon. */
function offmarketCommand(argv) {
    if (argv[0] !== "offmarket")
        return argv;
    const [, sub, ...rest] = argv;
    const bridge = sub === "fund" ? "bridge-out" : sub === "return" ? "bridge-in" : sub === "claim" ? "claim" : undefined;
    if (!bridge) {
        throw new Error("usage: typhoon-agent offmarket fund --to <OFFMARKET deposit address> --amount <USDC base units> | return [--amount <n>] | claim --tx <hash> (see SKILL.md)");
    }
    if (rest.includes("--chain"))
        throw new Error("OFFMARKET is on Polygon: leave --chain out");
    return [bridge, "--chain", "polygon", ...rest];
}
/** The vault's shadow account for `app` (`--nonce <n>`, default 0). The apps are on Starknet mainnet. */
function appShadow(agent, chainId, app, args) {
    if (chainId !== "SN_MAIN")
        throw new Error(`${app} is on Starknet mainnet; TYPHOON_RPC_URL serves ${chainId}`);
    const anonymizer = protocolById(chainId, "shadow").adapter;
    const nonce = optionalAmountFlag(args, "nonce") ?? 0n;
    if (nonce >= 1n << 64n)
        throw new Error("--nonce must be below 2^64");
    const account = vaultShadowAccount(agent.vault, BigInt(secret("TYPHOON_VIEWING_KEY")), anonymizer, app, nonce);
    return { app, anonymizer, dappName: appNameFelt(app), nonce, account };
}
/**
 * Runs an app command from the vault's shadow account for the app: moves the shortfall of what
 * the calls need there first (one funding per token, each a guarded transaction the guardrails
 * count), then makes the calls and brings the app's payouts back into the vault's notes.
 */
/** Printed with every shadow account action: Typhoon does not check what a shadow account calls (SKILL.md, Risks of shadow accounts). */
const SHADOW_RISK = "Typhoon checks only what moves into a shadow account, not what it calls: an order at a bad price or a wrong recipient loses what it uses. Check prices and recipients before acting.";
async function runApp(agent, provider, chainId, s, plan) {
    let status = await agent.status();
    // Refused before anything moves if the owner does not list Shadow Accounts.
    await agent.checkProtocol(s.anonymizer, status);
    const state = await shadowAccountState(provider, {
        vault: agent.vault,
        viewingKey: BigInt(secret("TYPHOON_VIEWING_KEY")),
        anonymizer: s.anonymizer,
        app: s.app,
        nonce: s.nonce,
        tokens: [...new Set(plan.needs.map((n) => n.token))],
    });
    const fundings = plan.needs.flatMap((need) => {
        const held = state.balances.find((b) => b.token === need.token)?.balance ?? 0n;
        if (held >= need.amount)
            return [];
        return [{ kind: "shadow-fund", anonymizer: s.anonymizer, dappName: s.dappName, nonce: s.nonce, token: need.token, amount: need.amount - held }];
    });
    // A funding the guardrails refuse is refused now, before any of them moves money.
    for (const intent of fundings)
        await agent.checkGuardrails(agent.plan(status, intent));
    // One proof per funding and one for the calls: all of them, or nothing moves.
    await remoteProofsAvailable(fundings.length + (plan.calls.length + plan.collect.length > 0 ? 1 : 0));
    const funded = [];
    const summary = () => ({ ...appOutput({ app: s.app, nonce: s.nonce.toString(), account: s.account, ...plan.details, funded }), risk: SHADOW_RISK });
    try {
        for (const intent of fundings) {
            const { transactionHash } = await agent.execute(intent, await wire(agent, provider, chainId, { at: status }));
            funded.push({ token: BigInt(intent.token), amount: intent.amount.toString(), transactionHash });
            // The next transaction is proven from a block that has this one.
            const receipt = await provider.getTransactionReceipt(transactionHash);
            status = await statusFrom(agent, BigInt(receipt.block_number ?? 0));
        }
        if (plan.calls.length === 0 && plan.collect.length === 0) {
            print({ ok: true, ...summary() });
            return;
        }
        const intent = {
            kind: "shadow-call",
            anonymizer: s.anonymizer,
            dappName: s.dappName,
            nonce: s.nonce,
            calls: plan.calls,
            collect: plan.collect,
        };
        const { transactionHash, noteIds } = await agent.shadowCall(intent, await wire(agent, provider, chainId, { at: status }));
        print({ ok: true, transactionHash, ...summary(), broughtBack: plan.collect.map((c, i) => ({ token: c.token, note: noteIds[i] })) });
    }
    catch (error) {
        if (funded.length === 0)
            throw error;
        // The funding settled: the money is in the vault's shadow account, and stays the vault's.
        print({
            ...failureOf(error),
            ...summary(),
            retry: `the funding settled: the money is in the vault's shadow account for ${s.app}. Run the same command again (it moves only what is still missing), or bring it back: typhoon-agent shadow-call --app ${s.app} --nonce ${s.nonce} --collect <token>`,
        });
        process.exitCode = 1;
    }
}
const now = async (provider) => BigInt((await provider.getBlock("latest")).timestamp);
/** Keys whose numbers are addresses or ids printed in hex; every other number an app command prints is an amount, in decimal. */
const HEX_KEYS = new Set(["vault", "token", "tokens", "account", "optionToken", "orderBook", "exerciser", "manager", "underlying", "quote", "base", "collateral", "owner", "note", "series", "redeemRequest"]);
/** What an app command prints: amounts as decimal strings (as `limits` prints them), addresses in hex. */
function appOutput(value, key = "") {
    if (typeof value === "bigint")
        return HEX_KEYS.has(key) ? value : value.toString();
    if (Array.isArray(value))
        return value.map((v) => appOutput(v, key));
    if (value && typeof value === "object")
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, appOutput(v, k)]));
    return value;
}
/** `troves|opus|supervega|arcx <action> [flags]`: a view prints what it reads; an action runs through `runApp`. */
async function appCommand(app, args, agent, provider, chainId) {
    const [action, ...rest] = args;
    const s = appShadow(agent, chainId, app, rest);
    const p = provider;
    const address = (name) => BigInt(flag(rest, name));
    const id = (name) => amountFlag(rest, name);
    const views = { ok: true, app, nonce: s.nonce.toString(), account: s.account };
    let plan;
    switch (`${app} ${action}`) {
        case "troves vaults": {
            const vaults = await trovesStrategies();
            print({ ok: true, vaults: vaults.map((v) => ({ ...v, tokens: v.tokens.map((t) => ({ symbol: t.symbol, address: t.address })) })) });
            // (addresses: hex; apy is a fraction, tvlUsd in dollars)
            return;
        }
        case "troves position": {
            const position = await trovesPosition(p, s.account, await trovesVault(p, address("vault")));
            print({ ...views, ...appOutput(position) });
            return;
        }
        case "troves deposit": {
            const vault = address("vault");
            const listed = (await trovesStrategies()).find((v) => v.vault === vault);
            if (!listed)
                throw new Error(`${hexAddress(vault)} is not a vault Troves lists (typhoon-agent troves vaults)`);
            if (listed.deprecated)
                throw new Error(`Troves no longer takes deposits into ${listed.name}`);
            const v = await trovesVault(p, vault);
            const amounts = v.kind === "ekubo-cl" ? [optionalAmountFlag(rest, "amount0"), optionalAmountFlag(rest, "amount1")] : [amountFlag(rest, "amount")];
            plan = await trovesDeposit(p, s.account, v, amounts);
            plan.details = { ...plan.details, strategy: listed.id };
            break;
        }
        case "troves withdraw":
            plan = await trovesWithdraw(p, s.account, await trovesVault(p, address("vault")), optionalAmountFlag(rest, "shares"));
            break;
        case "troves claim": {
            const ids = allFlags(rest, "id").map((x) => BigInt(x));
            plan = await trovesClaim(p, s.account, await trovesVault(p, address("vault")), ids.length ? ids : undefined);
            break;
        }
        case "opus troves":
            print({ ...views, troves: appOutput(await opusTroves(p, s.account)) });
            return;
        case "opus open":
            plan = await opusOpen(p, s.account, {
                token: address("token"),
                amount: amountFlag(rest, "amount"),
                borrow: amountFlag(rest, "borrow"),
                maxForgeFee: optionalAmountFlag(rest, "max-forge-fee"),
            });
            break;
        case "opus deposit":
            plan = await opusDeposit(p, s.account, { trove: id("trove"), token: address("token"), amount: amountFlag(rest, "amount") });
            break;
        case "opus withdraw":
            plan = await opusWithdraw(p, s.account, { trove: id("trove"), token: address("token"), amount: amountFlag(rest, "amount") });
            break;
        case "opus borrow":
            plan = await opusBorrow(p, s.account, { trove: id("trove"), amount: amountFlag(rest, "amount"), maxForgeFee: optionalAmountFlag(rest, "max-forge-fee") });
            break;
        case "opus repay":
            plan = await opusRepay(p, s.account, { trove: id("trove"), amount: amountFlag(rest, "amount") });
            break;
        case "opus close":
            plan = await opusClose(p, s.account, { trove: id("trove") });
            break;
        case "supervega markets": {
            const markets = await supervegaMarkets(p);
            const held = await Promise.all(markets.map((m) => provider.callContract({ contractAddress: hexAddress(m.optionToken), entrypoint: "balance_of", calldata: [hexAddress(s.account)] })));
            print({ ...views, markets: appOutput(markets.map((m, i) => ({ ...m, held: BigInt(held[i][0]) + (BigInt(held[i][1] ?? 0) << 128n) }))) });
            return;
        }
        case "supervega buy":
            plan = await supervegaBuy(p, s.account, { manager: address("manager"), amount: amountFlag(rest, "amount"), maxPrice: amountFlag(rest, "max-price"), now: await now(provider) });
            break;
        case "supervega exercise":
            plan = await supervegaExercise(p, s.account, { option: address("option"), amount: amountFlag(rest, "amount"), minPayout: amountFlag(rest, "min-payout") });
            break;
        case "supervega claim":
            plan = await supervegaClaim(p, s.account, { option: address("option") });
            break;
        case "arcx markets": {
            const [markets, open] = await Promise.all([arcxMarkets(p), arcxOpenOrders(p)]);
            print({
                ...views,
                markets: appOutput(markets.map((m) => {
                    const bids = open.filter((o) => o.market === m.id && o.side === "buy").map((o) => o.priceSteps);
                    const asks = open.filter((o) => o.market === m.id && o.side === "sell").map((o) => o.priceSteps);
                    return {
                        ...m,
                        bestBid: bids.length ? bids.reduce((a, b) => (a > b ? a : b)) : undefined,
                        bestAsk: asks.length ? asks.reduce((a, b) => (a < b ? a : b)) : undefined,
                    };
                })),
            });
            return;
        }
        case "arcx orders": {
            const [open, markets] = await Promise.all([arcxOpenOrders(p), arcxMarkets(p)]);
            const points = [...new Set(markets.map((m) => m.base))];
            const balances = await Promise.all(points.map((t) => provider.callContract({ contractAddress: hexAddress(t), entrypoint: "balance_of", calldata: [hexAddress(s.account)] })));
            print({
                ...views,
                orders: appOutput(open.filter((o) => o.owner === s.account)),
                points: appOutput(points.map((token, i) => ({ token, balance: BigInt(balances[i][0]) + (BigInt(balances[i][1] ?? 0) << 128n) }))),
            });
            return;
        }
        case "arcx buy":
        case "arcx sell": {
            const order = { market: id("market"), side: action, priceSteps: amountFlag(rest, "price"), lots: amountFlag(rest, "lots") };
            plan = hasFlag(rest, "now") ? await arcxMarketOrder(p, s.account, order) : await arcxLimitOrder(p, s.account, order);
            break;
        }
        case "arcx cancel":
            plan = await arcxCancel(p, s.account, { order: id("order") });
            break;
        default:
            throw new Error(`usage: typhoon-agent ${app} ${APP_ACTIONS[app]} (see SKILL.md)`);
    }
    await runApp(agent, provider, chainId, s, plan);
}
const APP_ACTIONS = {
    troves: "vaults | position | deposit | withdraw | claim",
    opus: "troves | open | deposit | withdraw | borrow | repay | close",
    supervega: "markets | buy | exercise | claim",
    arcx: "markets | orders | buy | sell | cancel",
};
async function main(argv) {
    const [command, ...args] = offmarketCommand(argv);
    if (SHOP_COMMANDS.has(command)) {
        await shopCommand(command, args, {
            env,
            print: (value, opts = {}) => print(value, { ...opts, laso: true }),
            scrub: (text) => redactTokens(redactCardNumbers(redact(text, REDACT))),
            failureOf,
            configDir: configDir(),
            realWorld,
            approvals: purchaseApprovals,
            bridgePlan,
            fundWallet,
            releaseReservation,
            vault: env("TYPHOON_VAULT"),
            get appUrl() {
                const url = env("TYPHOON_APP_URL", false);
                if (!url)
                    throw Object.assign(new LasoError("APP_URL_MISSING", "your setup file does not say where the Typhoon app is (TYPHOON_APP_URL), so the approval link cannot be made", { final: true }), {
                        tellHuman: 'To approve my purchases I need a newer setup file: open the Typhoon app, go to Agents, choose me, click "Download setup file" and tell me when it\'s downloaded.',
                    });
                return url;
            },
            mainnet: async () => {
                const { chainId } = await starknet();
                if (chainId !== "SN_MAIN")
                    throw new Error(`real-world payments are on Starknet mainnet; TYPHOON_RPC_URL serves ${chainId}`);
            },
        });
        return;
    }
    const { agent, provider, chainId } = await (starknetOpened = agentFromEnv());
    switch (command) {
        case "status": {
            const [status, agentFee, health, privatePayments] = await Promise.all([
                agent.status(),
                getAgentFee(provider, env("TYPHOON_REGISTRY")),
                paymaster().health().catch(() => undefined),
                agent.privatePaymentsOn(),
            ]);
            print({
                ok: true,
                version: SKILL_VERSION,
                ...status,
                agentTransactions: Number(status.agentTransactions),
                chainId,
                viewingKeySharedWith: viewingKeySharedWith(),
                // The paymaster sends every transaction and pays its gas and the STRK20 pool's fee.
                paymaster: health?.ok === true,
                // STRK in base units, as a decimal string, that every payment, swap, stake or app
                // move pays out of the vault's private STRK: Typhoon's fee.
                typhoonFee: agentFee.amount.toString(),
                // Whether the vault's private payments are on (false: run `register` first).
                privatePayments,
                // Everything but a transfer inside the pool is proven by the paymaster: how many more
                // it may prove today, for every agent (renews at 00:00 UTC).
                ...(provenByPaymaster() && health?.proving === true ? { screenedProofsLeftToday: Number(health.proofsLeftToday ?? 0) } : {}),
            });
            return;
        }
        case "register": {
            // Turns on the vault's private payments (once): signed here with the agent key,
            // proven and sent by the paymaster. Nothing moves and no fee is taken.
            await vaultAtProvingBlock(agent, provider);
            if (!(await agent.privatePaymentsOn()))
                await remoteProofsAvailable(1);
            const done = await agent.register(await wire(agent, provider, chainId));
            print({ ok: true, privatePayments: true, ...done });
            return;
        }
        case "limits": {
            print({ ok: true, ...limitsReport(await agent.limits()) });
            return;
        }
        case "protocols": {
            let allowed = [];
            try {
                allowed = (await agent.limits()).protocols;
            }
            catch (error) {
                if (!(error instanceof TyphoonError && error.code === "TY_GUARDRAILS_UNSET"))
                    throw error;
            }
            const known = protocolsFor(chainId);
            print({
                ok: true,
                chainId,
                protocols: known.map((p) => ({ ...p, allowed: allowed.includes(p.adapter) })),
                otherAllowedAdapters: allowed.filter((a) => !known.some((p) => p.adapter === a)),
            });
            return;
        }
        case "transfer":
        case "withdraw": {
            // --to is an address or the owner's name for an allowed recipient ("john").
            const to = await agent.resolveRecipient(flag(args, "to"));
            // A service wallet is an address on Base: on Starknet nobody holds the same number.
            if (serviceWalletNumbers().has(BigInt(to.address))) {
                throw new Error("that is one of your wallets on Base for real-world purchases, not a Starknet address: money sent there on Starknet would be lost. A purchase bridges what it needs there by itself (typhoon-agent card buy, giftcard buy, ...)");
            }
            const intent = {
                kind: command,
                token: flag(args, "token"),
                recipient: hexAddress(to.address),
                amount: BigInt(flag(args, "amount")),
            };
            // Refuse what the guardrails refuse before anything is proven.
            await agent.checkGuardrails(agent.plan(await agent.status(), intent));
            if (command === "withdraw")
                await remoteProofsAvailable(1);
            else if ((await getPoolPublicKey(provider, env("TYPHOON_POOL"), intent.recipient)) === 0n)
                throw new TyphoonError("TY_RECIPIENT_NOT_IN_POOL", intent.recipient);
            print({
                ok: true,
                transactionHash: (await settle(agent, provider, chainId, intent)).transactionHash,
                to: hexAddress(to.address),
                ...(to.name ? { toName: to.name } : {}),
            });
            return;
        }
        case "swap":
        case "stake":
        case "lend":
        case "unlend":
        case "interact": {
            const intent = await interactionOf(command, args, provider, chainId);
            // Refuse what the guardrails refuse (the protocol, the tokens, the limits) and what cannot be
            // proven today, before anything is sent.
            await agent.checkGuardrails(agent.plan(await agent.status(), intent));
            await remoteProofsAvailable(1);
            const { transactionHash } = await settle(agent, provider, chainId, intent);
            // Amounts in base units as decimal strings, as `limits` prints them.
            print({
                ok: true,
                transactionHash,
                protocol: intent.protocol,
                adapter: hexAddress(intent.adapter),
                tokenIn: hexAddress(intent.tokenIn),
                amountIn: intent.amountIn.toString(),
                tokenOut: hexAddress(intent.tokenOut),
                quoted: intent.quoted?.toString(),
                minOut: intent.minOut.toString(),
            });
            return;
        }
        case "bridge-out": {
            const request = {
                chain: flag(args, "chain"),
                to: flag(args, "to"),
                amount: amountFlag(args, "amount"),
                fast: hasFlag(args, "fast"),
                maxFee: optionalAmountFlag(args, "max-fee"),
            };
            try {
                const done = await sendBridgeOut(agent, provider, chainId, request);
                // The recipient gets the amount less Circle's fees (at most maxFee), in seconds (--fast) or minutes.
                print({ ok: true, ...done });
            }
            catch (error) {
                if (!error?.bridge)
                    throw error;
                const { reservation: _r, ...reserved } = error.bridge;
                print({ ...failureOf(error), ...reserved, tellHuman: "The money is safe: it is set aside in your vault and was not sent. The second step was refused, and I will finish this same transfer once that is fixed." });
                process.exitCode = 1;
            }
            return;
        }
        case "bridge-release": {
            const reservation = reservedBridge(args, chainId);
            await remoteProofsAvailable(1);
            const { transactionHash } = await release(agent, provider, chainId, reservation);
            print({ ok: true, transactionHash });
            return;
        }
        case "bridge-in": {
            protocolById(chainId, "bridge-in");
            const instructions = await bridgeInInstructions({
                vault: agent.vault,
                viewingKey: BigInt(secret("TYPHOON_VIEWING_KEY")),
                chain: flag(args, "chain"),
                amount: optionalAmountFlag(args, "amount"),
                nonce: optionalAmountFlag(args, "nonce"),
                fast: hasFlag(args, "fast"),
            });
            print({ ok: true, ...instructions, nonce: instructions.nonce.toString() });
            return;
        }
        case "claim": {
            const inbound = protocolById(chainId, "bridge-in").adapter;
            const intent = await bridgeInClaim({
                vault: agent.vault,
                viewingKey: BigInt(secret("TYPHOON_VIEWING_KEY")),
                chain: flag(args, "chain"),
                transaction: flag(args, "tx"),
                nonce: optionalAmountFlag(args, "nonce"),
            });
            const status = await agent.status();
            await agent.checkProtocol(inbound, status);
            await remoteProofsAvailable(1);
            const { transactionHash } = await agent.claim(intent, await wire(agent, provider, chainId, { at: status }));
            print({ ok: true, transactionHash, chain: intent.chain, amount: intent.minted.toString() });
            return;
        }
        case "shadow-account": {
            const s = shadowFlags(args, chainId);
            // The balances of the tokens the owner set rules for, and of any other `--token`.
            let tokens = [];
            try {
                tokens = (await agent.limits()).tokens.map((t) => t.token);
            }
            catch (error) {
                if (!(error instanceof TyphoonError && error.code === "TY_GUARDRAILS_UNSET"))
                    throw error;
            }
            for (const token of allFlags(args, "token"))
                if (!tokens.includes(BigInt(token)))
                    tokens.push(BigInt(token));
            const state = await shadowAccountState(provider, {
                vault: agent.vault,
                viewingKey: BigInt(secret("TYPHOON_VIEWING_KEY")),
                anonymizer: s.anonymizer,
                app: s.app,
                nonce: s.nonce,
                tokens,
            });
            print({
                ok: true,
                app: s.app,
                nonce: s.nonce.toString(),
                account: state.address,
                deployed: state.deployed,
                balances: state.balances.map((b) => ({ token: b.token, balance: b.balance.toString() })),
            });
            return;
        }
        case "shadow-fund": {
            const s = shadowFlags(args, chainId);
            const intent = {
                kind: "shadow-fund",
                anonymizer: s.anonymizer,
                dappName: s.dappName,
                nonce: s.nonce,
                token: flag(args, "token"),
                amount: amountFlag(args, "amount"),
            };
            // Refused if the shadow account contract has the account elsewhere, and if the guardrails refuse it.
            await shadowAccountState(provider, {
                vault: agent.vault,
                viewingKey: BigInt(secret("TYPHOON_VIEWING_KEY")),
                anonymizer: s.anonymizer,
                app: s.app,
                nonce: s.nonce,
                tokens: [],
            });
            await agent.checkGuardrails(agent.plan(await agent.status(), intent));
            await remoteProofsAvailable(1);
            const { transactionHash, plan } = await settle(agent, provider, chainId, intent);
            print({
                ok: true,
                transactionHash,
                app: s.app,
                nonce: s.nonce.toString(),
                account: plan.payment.fundShadow?.account,
                token: hexAddress(intent.token),
                amount: intent.amount.toString(),
            });
            return;
        }
        case "shadow-call": {
            const s = shadowFlags(args, chainId);
            const intent = {
                kind: "shadow-call",
                anonymizer: s.anonymizer,
                dappName: s.dappName,
                nonce: s.nonce,
                calls: parseShadowCalls(optionalFlag(args, "calls") ?? "[]"),
                collect: allFlags(args, "collect").map(parseCollect),
            };
            const status = await agent.status();
            // Refused if the owner does not list Shadow Accounts, before anything else.
            await agent.checkProtocol(s.anonymizer, status);
            await remoteProofsAvailable(1);
            const { transactionHash, account, noteIds } = await agent.shadowCall(intent, await wire(agent, provider, chainId, { at: status }));
            print({
                ok: true,
                transactionHash,
                app: s.app,
                nonce: s.nonce.toString(),
                account,
                calls: intent.calls.length,
                risk: SHADOW_RISK,
                broughtBack: intent.collect.map((c, i) => ({
                    token: c.token,
                    policy: c.policy.type === "exact" ? c.policy.amount.toString() : c.policy.type,
                    note: noteIds[i],
                })),
            });
            return;
        }
        case "troves":
        case "opus":
        case "supervega":
        case "arcx":
            await appCommand(command, args, agent, provider, chainId);
            return;
        default:
            throw new Error("usage: typhoon-agent status | limits | protocols | transfer | withdraw | swap | stake | lend | unlend | interact | bridge-out | bridge-release | bridge-in | claim | shadow-account | shadow-fund | shadow-call | troves | opus | supervega | arcx | offmarket | card-wallet | shop | card | orders | giftcard | payout | payout-status | pay-bill | bank-recipients | reloadable | laso-link | ledger | profile (see SKILL.md)");
    }
}
/** An address as 0x hex, for printing once settled: it never throws (that would print ok: false). */
function hexAddress(x) {
    try {
        return `0x${BigInt(x).toString(16)}`;
    }
    catch {
        return String(x);
    }
}
/** Refusals after which running the same command again can succeed. */
const RETRYABLE = new Set(["TY_SLOT_USED", "TY_OUTPUT_BELOW_MINIMUM", "TY_PRICE_STALE", "TY_MIN_OUT_TOO_LOW", "TY_TRADE_EXPIRED"]);
/** A screening verdict in a prover's refusal (STRK20 SDK's mapping), plainly. */
function screeningVerdictFrom(error) {
    if (!(error instanceof Error) || error.name !== "ProvingServiceError" || !strk20Loaded?.screeningErrorFromProvingError)
        return undefined;
    const verdict = strk20Loaded.screeningErrorFromProvingError(error);
    if (!verdict)
        return undefined;
    return verdict.name === "ScreeningRejected"
        ? {
            code: "SCREENING_REJECTED",
            reason: `the screening service refused the address it screens for this transaction (for a swap or stake, the Typhoon registry; for a shadow call, the shadow account): ${verdict.message}`,
            final: true,
        }
        : { code: "SCREENING_UNAVAILABLE", reason: `screening could not be completed; retry later (${verdict.message})`, final: false };
}
/** What a failed command prints. */
function failureOf(error) {
    if (error instanceof LasoError) {
        return {
            ok: false,
            code: error.code,
            reason: error.message,
            final: error.final,
            ...(error.charged === false ? { charged: false } : {}),
            ...(error.tellHuman ? { tellHuman: error.tellHuman } : {}),
            ...(error.next ? { next: error.next } : {}),
            ...(error.cards ? { cards: error.cards } : {}),
            ...(error.setup ? { setup: error.setup } : {}),
            ...(error.kycUrl ? { kycUrl: error.kycUrl } : {}),
            ...(error.verificationUrl ? { verificationUrl: error.verificationUrl } : {}),
            ...(error.requiredFields ? { requiredFields: error.requiredFields } : {}),
            ...(error.prefill ? { prefill: error.prefill } : {}),
        };
    }
    if (error instanceof Error && error.name === "ScreenedProofError") {
        // The paymaster's screened proof: final unless trying again can succeed at no extra cost.
        if (error.code === "TY_SCREENING_UNAVAILABLE")
            return { ok: false, code: error.code, reason: error.message, final: true };
        return { ok: false, code: error.code, reason: error.message, final: error.final !== false, ...(error.starkscanJob ? { starkscanJob: error.starkscanJob } : {}) };
    }
    const refusal = typhoonErrorFrom(error);
    const screening = screeningVerdictFrom(error) ?? poolScreeningRefusalFrom(error);
    const stale = staleInputsFrom(error);
    if (stale) {
        // Still behind after the agent waited: nothing was proven or sent; the same command works later.
        return { ok: false, code: "NOTES_SETTLING", reason: stale.message, final: false };
    }
    if (error instanceof OwnChannelUnconfirmedError) {
        // Only the vault's own channel was sent, not what was asked for: running it again is safe.
        return {
            ok: false,
            code: "OWN_CHANNEL_UNCONFIRMED",
            ownChannelTransaction: error.transactionHash,
            reason: error.message,
            final: false,
            next: "nothing was paid. Wait 2 minutes, then run the same command again",
        };
    }
    if (error instanceof OwnChannelMissingError)
        return { ok: false, code: "OWN_CHANNEL_MISSING", reason: error.message, final: false, next: "nothing was paid. Wait 2 minutes, then run the same command again" };
    if (error instanceof ProofRejectedError) {
        // The network refused this prover's proof: nothing was sent, and only a newer skill helps.
        return {
            ok: false,
            code: error.code,
            reason: error.message,
            final: true,
            tellHuman: "Starknet refused my transaction's proof: Nothing was sent or paid. I need the skill's latest release (then I run install again)",
        };
    }
    if (error instanceof TransactionUnconfirmedError) {
        // Sent, result unknown: never retried blindly (it may still settle).
        return { ok: false, code: "UNCONFIRMED", transactionHash: error.transactionHash, reason: error.message, final: true };
    }
    if (refusal) {
        // Refused by the vault or by the guardrails inside the proof, or a configuration that does
        // not match the chain. Only a lost race, a price that moved before a swap settled (the
        // command quotes again), an oracle price that is briefly out of date, and a swap the
        // reference prices value below its input (they lag a fast market) are retryable.
        // A buy the trading rules hold back: the owner's approval of it lets it through.
        const approval = refusal.approvalLink
            ? { approvalLink: refusal.approvalLink, tellHuman: `This buy needs your approval (${refusal.message.replace(/^TY_[A-Z_]+: /, "")}). Open this link to approve it: ${refusal.approvalLink}` }
            : {};
        return { ok: false, code: refusal.code, reason: refusal.message, final: !RETRYABLE.has(refusal.code), ...approval };
    }
    if (screening)
        return { ok: false, ...screening };
    const reason = error instanceof Error ? error.message : String(error);
    // The node did not answer, or refused for rate: nothing to do with the vault or the limits.
    if (NODE_DOWN.test(`${reason} ${error?.cause?.code ?? ""}`)) {
        return { ok: false, code: "RPC_UNAVAILABLE", reason: `the Starknet node did not answer: ${reason.slice(0, 400)}`, final: false, next: "wait a minute and run the same command again. If it keeps failing, ask your human for another Starknet node address and run: typhoon-agent rpc --url <address>" };
    }
    return { ok: false, code: "ERROR", reason, final: false };
}
const NODE_DOWN = /fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|too many requests|rate limit|-32029|-32011|-32007|\b(?:429|502|503|504)\b.*(?:gateway|unavailable|too many)/i;
main(process.argv.slice(2)).catch((error) => {
    print(failureOf(error));
    process.exitCode = 1;
});
