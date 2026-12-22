// STRK20-style encryption, mirroring contracts/src/crypto.cairo word for word.
//
//   R = r·G                     (fresh scalar r; only R.x is published — x-only keys)
//   S = r·K  ==  k·R            (ECDH on the STARK curve; S.x is the shared secret)
//   c_i = p_i + h(TAG, S.x, salt, i)       (Poseidon keystream, additive over the field)
//
// Same constructions STRK20 uses for EncChannelInfo / EncPrivateKey / EncUserAddr.
//
// The guardrails derive (`TyphoonRegistry::privacy_compute`, inside the proof) decrypts the
// guardrails and the spend records to enforce them. The agent holds the same viewing key, so the
// SDK decrypts them too, to tell the agent its limits before it pays (./limits.ts). Only the
// proof decides whether a payment happens.

import { ec, hash } from "starknet";
import { FELT_PRIME, TAGS } from "./constants.ts";

const curve = ec.starkCurve;
const Point = curve.ProjectivePoint;
/** STARK curve order. */
export const CURVE_ORDER: bigint = curve.CURVE.n;

export const poseidon = (values: bigint[]): bigint => curve.poseidonHashMany(values);

/** Reduces into [0, P). */
export const felt = (x: bigint): bigint => ((x % FELT_PRIME) + FELT_PRIME) % FELT_PRIME;

/** STRK20 viewing keys are non-zero and below half the curve order. */
export function isCanonicalKey(key: bigint): boolean {
  return key > 0n && key < CURVE_ORDER / 2n;
}

/** `(k·G).x` — STRK20's public viewing key (also a STARK public key). */
export function derivePublicKey(privateKey: bigint): bigint {
  return Point.BASE.multiply(privateKey).toAffine().x;
}

/** The curve point with x-coordinate `x` (either of ±P; their multiples share an x). */
export function pointFromX(x: bigint) {
  return Point.fromHex("02" + x.toString(16).padStart(64, "0"));
}

export function isValidPublicKey(x: bigint): boolean {
  if (x === 0n) return false;
  try {
    pointFromX(x);
    return true;
  } catch {
    return false;
  }
}

/** `(secret·P).x` where P has x-coordinate `publicKey`. Symmetric: sharedX(r, K) == sharedX(k, R.x). */
export function sharedX(secret: bigint, publicKey: bigint): bigint {
  return pointFromX(publicKey).multiply(secret).toAffine().x;
}

/** A uniformly random canonical scalar in [1, n/2). */
export function randomScalar(): bigint {
  const bytes = new Uint8Array(32);
  for (;;) {
    crypto.getRandomValues(bytes);
    bytes[0] &= 0x07; // 251 bits
    const x = BigInt("0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
    if (isCanonicalKey(x)) return x;
  }
}

/** A random non-zero felt (salts). */
export function randomFelt(): bigint {
  return randomScalar();
}

/** STRK20's identity key for (user, contract): `h(IDENTITY_KEY_TAG, user, k, contract)`. */
export function computeIdentityKey(user: bigint, userPrivateKey: bigint, contract: bigint): bigint {
  return poseidon([TAGS.STRK20_IDENTITY_KEY, user, userPrivateKey, contract]);
}

/** STRK20's id of note `index` in a channel's `token` subchannel: `h(NOTE_ID_TAG, ck, token, index, 0)`. */
export function computeNoteId(channelKey: bigint, token: bigint, index: bigint): bigint {
  return poseidon([TAGS.STRK20_NOTE_ID, channelKey, token, index, 0n]);
}

/**
 * STRK20's nullifier of that note, which the pool records when the note is spent:
 * `h(NULLIFIER_TAG, ck, token, index, 0, k)`, k the owner's private viewing key.
 */
export function computeNullifier(channelKey: bigint, token: bigint, index: bigint, viewingKey: bigint): bigint {
  return poseidon([TAGS.STRK20_NULLIFIER, channelKey, token, index, 0n, viewingKey]);
}

/**
 * The one call a bridge out's reserved note may pay, as the registry records it and the vault
 * checks it: `h(RESERVATION_TAG, vault, viewing_key, adapter, token, amount, h(calldata))`.
 */
export function reservationHash(
  vault: bigint,
  viewingKey: bigint,
  adapter: bigint,
  token: bigint,
  amount: bigint,
  calldata: bigint[],
): bigint {
  return poseidon([TAGS.RESERVATION, vault, viewingKey, adapter, token, amount, poseidon(calldata)]);
}

// ── Guardrails ciphertext ─────────────────────────────────────────────────────────────────

export const guardrailsMask = (shared: bigint, salt: bigint, index: number): bigint =>
  poseidon([TAGS.GUARDRAILS_ENC, shared, salt, BigInt(index)]);

export function encryptGuardrailsWords(plaintext: bigint[], shared: bigint, salt: bigint): bigint[] {
  return plaintext.map((p, i) => felt(p + guardrailsMask(shared, salt, i)));
}

/** `p_i = c_i - h(GUARDRAILS_ENC_TAG, S.x, salt, i)`. */
export function decryptGuardrailsWords(ciphertext: bigint[], shared: bigint, salt: bigint): bigint[] {
  return ciphertext.map((c, i) => felt(c - guardrailsMask(shared, salt, i)));
}

/**
 * `h(GUARDRAILS_COMMIT_TAG, S.x, salt, owner, len, plaintext...)` — a MAC under the ECDH secret.
 * `owner` is the vault's owner public key.
 */
export function guardrailsCommitment(
  shared: bigint,
  salt: bigint,
  owner: bigint,
  plaintext: bigint[],
): bigint {
  return poseidon([TAGS.GUARDRAILS_COMMIT, shared, salt, owner, BigInt(plaintext.length), ...plaintext]);
}

// ── Spend-state chain ─────────────────────────────────────────────────────────────────────

/** Slot `index` of a vault's spend-state chain: `h(STATE_SLOT_TAG, identity_key, index, 0)`. */
export const stateSlotId = (identityKey: bigint, index: bigint): bigint =>
  poseidon([TAGS.STATE_SLOT, identityKey, index, 0n]);

/** Keystream word `j` of slot `index`: `h(STATE_ENC_TAG, identity_key, index, salt, j)`. */
export const stateMask = (identityKey: bigint, index: bigint, salt: bigint, word: number): bigint =>
  poseidon([TAGS.STATE_ENC, identityKey, index, salt, BigInt(word)]);

/** `s_j = e_j - stateMask(j)`: a spend record as the derive wrote it. */
export function decryptStateWords(ciphertext: bigint[], identityKey: bigint, index: bigint, salt: bigint): bigint[] {
  return ciphertext.map((c, j) => felt(c - stateMask(identityKey, index, salt, j)));
}

/** StarkWare's shadow account anonymizer's primer class (`PRIMER_CLASS_HASH`): every shadow account's address derives from it. */
export const SHADOW_PRIMER_CLASS_HASH = 0x00123e6bc1c14ae9934e933d3f64916a6116dd6b036a922b2b1f0815e0d1d300n;

/** The commitment the anonymizer binds a shadow account to: `h(h(identity_key, dapp_name), nonce)`. */
export function shadowCommitment(identityKey: bigint, dappName: bigint, nonce: bigint): bigint {
  return poseidon([poseidon([identityKey, dappName]), nonce]);
}

/** The vault's shadow account for `anonymizer`, `dappName` and `nonce` (where the anonymizer deploys it). */
export function shadowAccountAddress(vault: bigint, viewingKey: bigint, anonymizer: bigint, dappName: bigint, nonce: bigint): bigint {
  const commitment = shadowCommitment(computeIdentityKey(vault, viewingKey, anonymizer), dappName, nonce);
  return BigInt(hash.calculateContractAddressFromHash(commitment, SHADOW_PRIMER_CLASS_HASH, [], anonymizer));
}
