// Shadow Accounts (StarkWare): a Starknet account of the vault's own, one per app name and number,
// that the agent can use with any Starknet app (Troves, Opus, SuperVega, ArcX...), the apps
// that have no STRK20 adapter of their own. The account's address comes from the vault's STRK20
// identity, so no one can tell it is the vault's; only the vault (its agent or its owner) can
// make it act, through StarkWare's shadow account contract, which only the STRK20 pool may call.
//
// The agent uses one in two kinds of transaction:
//   - funding (`TyphoonAgent.execute` of a `ShadowFundIntent`): a guarded transaction. The amount
//     leaves the vault's notes for the shadow account; the guardrails derive checks Shadow
//     Accounts is in the owner's list, recomputes the account from the vault's identity (it can
//     only be the vault's own) and counts the amount against the limits, like a payment.
//   - a call (`TyphoonAgent.shadowCall`): the shadow account makes the calls (approve, deposit,
//     borrow...), then the shadow account contract pays tokens it holds back into the vault's
//     notes. Nothing leaves the vault's notes, so nothing is counted; the owner must still list
//     Shadow Accounts, and the agent be active.
//
// What the calls do is not checked: the shadow account may call any app, at the agent's own risk.
// The guardrails bound only what moves into it (the owner's limits). The pool screens what comes back from a shadow account
// (policy Delegated: the address screened is the shadow account's), so a call that brings tokens
// back needs a screening attestation, which StarkWare's proving service or a screening service
// gets.
//
// Checked on Starknet mainnet on 2026-12-06: the shadow account contract's ABI (its
// `privacy_invoke_with_computation(identity_commitment, calls: Array<Call>, open_notes:
// Span<OpenNote>)`, `CollectPolicy { All, Diff, Exact(u128) }`), its screening policy (Delegated),
// and that the addresses computed here are the ones it deploys to (`get_shadow_account`).
import { hash, num, shortString } from "starknet";
import { FELT_PRIME, U128_MAX } from "./constants.js";
import { computeIdentityKey, shadowAccountAddress, shadowCommitment } from "./crypto.js";
const big = (x) => BigInt(num.toHex(x));
const hex = (x) => num.toHex(x);
/** StarkWare's shadow account contract on Starknet mainnet (`IShadowAccountAnonymizer`). */
export const SHADOW_ACCOUNTS_MAINNET = 0x04f33230dc57855c6e7eabe66dfa0fde82c5458fd0e54827cdb7cb4c474888a7n;
/** An app name as the felt the shadow account contract takes: a short string of 1 to 31 ASCII characters. */
export function appNameFelt(app) {
    if (!/^[\x21-\x7e]{1,31}$/.test(app))
        throw new Error("the app name must be 1 to 31 printable ASCII characters, no spaces");
    return BigInt(shortString.encodeShortString(app));
}
/** The vault's shadow account for `app` and `nonce`: where the shadow account contract deploys it. */
export function vaultShadowAccount(vault, viewingKey, anonymizer, app, nonce) {
    return shadowAccountAddress(vault, viewingKey, anonymizer, appNameFelt(app), nonce);
}
/** `to.entrypoint(calldata)`, as the shadow account makes it. */
export function shadowCall(to, entrypoint, calldata = []) {
    return { to: big(to), selector: big(hash.getSelectorFromName(entrypoint)), calldata: calldata.map(big) };
}
/**
 * The shadow account contract's `privacy_invoke_with_computation` arguments after the commitment
 * (which the pool puts first, from `privacy_compute`): the calls, then the vault's open notes with
 * what each collects. Serde: `Array<Call>` = [len, (to, selector, calldata_len, ...calldata)...],
 * `Span<OpenNote>` = [len, (note_id, token, policy...)...], `CollectPolicy` = [0] all, [1] diff,
 * [2, amount] exact.
 */
export function shadowInvokeData(calls, notes) {
    const out = [BigInt(calls.length)];
    for (const c of calls)
        out.push(c.to, c.selector, BigInt(c.calldata.length), ...c.calldata);
    out.push(BigInt(notes.length));
    for (const n of notes) {
        out.push(n.noteId, n.token);
        if (n.policy.type === "all")
            out.push(0n);
        else if (n.policy.type === "diff")
            out.push(1n);
        else
            out.push(2n, n.policy.amount);
    }
    return out;
}
const feltOf = (value, what) => {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint")
        throw new Error(`${what} must be a number`);
    const text = String(value);
    if (!/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(text))
        throw new Error(`${what} must be a hex (0x...) or decimal number`);
    const x = BigInt(text);
    if (x >= FELT_PRIME)
        throw new Error(`${what} is not a felt`);
    return x;
};
/**
 * Calls written as JSON: `[{"to": "0x...", "entrypoint": "approve", "calldata": ["0x...", "100", "0"]}]`
 * (`"selector": "0x..."` instead of `entrypoint` also works). Calldata is the call's serialized
 * felts: a u256 is two felts (low, high).
 */
export function parseShadowCalls(json) {
    let parsed;
    try {
        parsed = JSON.parse(json);
    }
    catch {
        throw new Error("--calls must be a JSON array of calls");
    }
    if (!Array.isArray(parsed))
        throw new Error("--calls must be a JSON array of calls");
    if (parsed.length > 32)
        throw new Error("at most 32 calls");
    return parsed.map((c, i) => {
        if (typeof c !== "object" || c === null)
            throw new Error(`call ${i} must be an object`);
        const { to, entrypoint, selector, calldata } = c;
        if ((entrypoint === undefined) === (selector === undefined))
            throw new Error(`call ${i} needs either "entrypoint" or "selector"`);
        if (entrypoint !== undefined && (typeof entrypoint !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entrypoint))) {
            throw new Error(`call ${i}'s entrypoint must be a function name`);
        }
        if (calldata !== undefined && !Array.isArray(calldata))
            throw new Error(`call ${i}'s calldata must be an array`);
        const target = feltOf(to, `call ${i}'s "to"`);
        if (target === 0n)
            throw new Error(`call ${i}'s "to" is zero`);
        return {
            to: target,
            selector: entrypoint !== undefined ? big(hash.getSelectorFromName(entrypoint)) : feltOf(selector, `call ${i}'s selector`),
            calldata: (calldata ?? []).map((x, j) => feltOf(x, `call ${i}'s calldata[${j}]`)),
        };
    });
}
/** `--collect <token>[:all|:diff|:<amount>]` (default all). */
export function parseCollect(spec) {
    const [token, how = "all", ...rest] = spec.split(":");
    if (rest.length)
        throw new Error(`--collect ${spec}: expected <token>[:all|:diff|:<amount>]`);
    const address = feltOf(token, "--collect's token");
    if (how === "all")
        return { token: address, policy: { type: "all" } };
    if (how === "diff")
        return { token: address, policy: { type: "diff" } };
    const amount = feltOf(how, "--collect's amount");
    if (amount === 0n || amount > U128_MAX)
        throw new Error("--collect's amount must be positive and fit in 128 bits");
    return { token: address, policy: { type: "exact", amount } };
}
/** The shadow account contract's commitment for the vault's account (`privacy_compute`'s result). */
export function vaultShadowCommitment(vault, viewingKey, anonymizer, app, nonce) {
    return shadowCommitment(computeIdentityKey(vault, viewingKey, anonymizer), appNameFelt(app), nonce);
}
/**
 * The vault's shadow account for `app` and `nonce`, as public reads see it: its address, whether
 * the shadow account contract has deployed it yet (on its first call), and its balance of each of
 * `tokens`. The address is refused if the contract deployed that account elsewhere (a changed
 * contract): funding it would lose the funds.
 */
export async function shadowAccountState(provider, params) {
    const { vault, viewingKey, anonymizer, app, nonce, tokens } = params;
    const address = vaultShadowAccount(vault, viewingKey, anonymizer, app, nonce);
    const commitment = vaultShadowCommitment(vault, viewingKey, anonymizer, app, nonce);
    const [deployedAt] = await provider.callContract({ contractAddress: hex(anonymizer), entrypoint: "get_shadow_account", calldata: [hex(commitment)] });
    const deployed = big(deployedAt) !== 0n;
    if (deployed && big(deployedAt) !== address) {
        throw new Error(`the shadow account contract has this account at ${num.toHex(deployedAt)}, not ${hex(address)}: refusing to use it`);
    }
    const balances = await Promise.all(tokens.map(async (token) => {
        const [low, high] = await provider.callContract({ contractAddress: hex(token), entrypoint: "balance_of", calldata: [hex(address)] });
        return { token, balance: big(low) + (big(high ?? 0) << 128n) };
    }));
    return { address, deployed, balances };
}
