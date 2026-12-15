// The authorization a vault signature covers — mirror of `TyphoonVault::authorization_hash`.
//
// SNIP-12 rev 1: poseidon('StarkNet Message', domain, signer, struct), with
//   struct = poseidon(TYPE_HASH, vault, pool, role, actions_hash)
//   actions_hash = poseidon(compile_actions calldata)
// Both envelopes name the vault, signed raw: the agent's with the agent key, the owner's with the
// vault's owner key (derived from the owner's connect signature, `ownerKeyFromSeed`). No wallet
// address enters either.
import { num, shortString } from "starknet";
import { AUTHORIZATION_TYPE_HASH, AUTH_DOMAIN_NAME, AUTH_DOMAIN_VERSION, OWNER_ACTION_TAG, ROLE_AGENT, ROLE_OWNER, STARKNET_DOMAIN_TYPE_HASH, STARKNET_MESSAGE, } from "./constants.js";
import { poseidon } from "./crypto.js";
const big = (x) => BigInt(num.toHex(x));
const chainFelt = (chainId) => typeof chainId === "string" && !chainId.startsWith("0x")
    ? BigInt(shortString.encodeShortString(chainId))
    : big(chainId);
export const actionsHash = (compileCalldata) => poseidon(compileCalldata.map(big));
function domainHash(chainId) {
    return poseidon([
        STARKNET_DOMAIN_TYPE_HASH,
        BigInt(shortString.encodeShortString(AUTH_DOMAIN_NAME)),
        BigInt(AUTH_DOMAIN_VERSION),
        chainFelt(chainId),
        1n,
    ]);
}
function structHash(p, role) {
    return poseidon([AUTHORIZATION_TYPE_HASH, big(p.vault), big(p.pool), role, big(p.actionsHash)]);
}
/** What the agent key signs. */
export function agentAuthorizationHash(p) {
    return poseidon([STARKNET_MESSAGE, domainHash(p.chainId), big(p.vault), structHash(p, ROLE_AGENT)]);
}
/** What the vault's owner key signs for an owner-role STRK20 transaction (also for the vault). */
export function ownerAuthorizationHash(p) {
    return poseidon([STARKNET_MESSAGE, domainHash(p.chainId), big(p.vault), structHash(p, ROLE_OWNER)]);
}
/**
 * What the vault's owner key signs for an owner action — mirror of `crypto::owner_action_hash`:
 * poseidon(TYPHOON_OWNER_ACTION:V1, chain_id, target, action, nonce, poseidon(params)).
 * `target` is the registry (create_vault, set_guardrails) or the vault (the others); `nonce` is 0
 * for create_vault, the guardrails version being replaced for set_guardrails, and the vault's
 * `get_owner_nonce` for the vault's actions.
 */
export function ownerActionHash(p) {
    return poseidon([
        OWNER_ACTION_TAG,
        chainFelt(p.chainId),
        big(p.target),
        p.action,
        big(p.nonce),
        poseidon(p.params.map(big)),
    ]);
}
