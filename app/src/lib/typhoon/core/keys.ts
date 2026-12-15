// The vault's keys, derived from one SNIP-12 typed-message signature of the owner's wallet.
//
// Same scheme as the Veil SDK (veil_contracts/sdk/src/viewingKey.ts): the wallet signs one fixed
// typed message, the signature (r, s) is hashed with Poseidon, and the hash is rehashed until it
// lands in STRK20's canonical range 0 < k < curve_order/2 (rehashing, not `mod`, keeps it
// uniform). The agent still stores the keys it is given (agent.env); the derivation means the
// owner can never lose them — they come back from the wallet alone, on any device.
//
// Differences from Veil, all for domain separation:
// * the message names the Typhoon registry and the owner wallet, and the SNIP-12 domain carries
//   the chain id, so a signature for one deployment / chain / wallet never yields another's keys
//   (the SNIP-12 hash also binds the signing account);
// * it is SNIP-12 revision 1 (Veil's is revision 0), like every other message Typhoon's owner
//   signs, with typed fields the wallet can display;
// * four keys come from the one signature, under distinct tags:
//     owner key      o   = rehash(poseidon(TYPHOON_OWNER_KEY:V1,     r, s))
//     viewing key    k   = rehash(poseidon(TYPHOON_VIEWING_KEY:V1,   r, s))
//     agent key      a_i = rehash(poseidon(TYPHOON_AGENT_KEY:V1,     r, s, i))
//     submitter key  g_i = rehash(poseidon(TYPHOON_SUBMITTER_KEY:V1, r, s, i))
//   `i` is the agent-key index: the vault is created with a_0, and each rotation moves to the next
//   unused index.
// * one wallet may own several vaults (one per agent), numbered v = 0, 1, 2… in the registry
//   (`create_vault(index, …)`). They all come from the same one signature: for v ≥ 1 the vault
//   index is hashed in right after (r, s),
//     o_v   = rehash(poseidon(TYPHOON_OWNER_KEY:V1,     r, s, v))
//     k_v   = rehash(poseidon(TYPHOON_VIEWING_KEY:V1,   r, s, v))
//     a_v,i = rehash(poseidon(TYPHOON_AGENT_KEY:V1,     r, s, v, i))
//     g_v,i = rehash(poseidon(TYPHOON_SUBMITTER_KEY:V1, r, s, v, i))
//   The owner key o_v is the vault's owner on-chain: the registry salts the vault's address with
//   its public key and every owner action (guardrails, pause, agent key, upgrade) is signed with
//   it, so no wallet address is recorded and anyone (a paymaster) can submit them. It never
//   leaves the owner's browser: the agent gets k_v, a_v,i, g_v,i only.
//   Vault 0 keeps the inputs above unchanged, so a vault-0 key is exactly what it was before
//   vaults were numbered. (Poseidon pads by length, so a 4-felt input never equals a 3- or
//   5-felt one: vault 0's a_i, [tag, r, s, i], is not vault v's k_v, which has another tag, nor its
//   a_v,i, which has five felts.) Every vault's keys are independent to anyone without (r, s): an
//   agent holds only its own vault's k_v, a_v,i, g_v,i. Pass the index with `forVault(seed, v)`. g_i is the key of the agent's own gas account (an OpenZeppelin account at a
//   counterfactual address, see `submitterAddress`) that sends settle transactions; it rotates
//   with the agent key. The agent holds k, a_i and g_i but never (r, s), so it cannot compute
//   a_{i+1}: rotation still locks out a revoked agent key. That is also why agent.env carries the
//   derived keys rather than the signature: handing over (r, s) would hand over every future key.
//
// Determinism: re-deriving requires the wallet to produce the same (r, s) for the same typed
// data. Starknet accounts that sign with RFC-6979 ECDSA over the message hash do (Veil's SDK
// relies on the same property); some account-abstraction signers (multisig, passkey/WebAuthn,
// MPC, guardian schemes) may not. Veil's pilot app reacts by caching the key in localStorage;
// Typhoon instead *tests* determinism before the irreversible step: `deriveVaultKeys` with
// `confirm: true` asks the wallet to sign twice and refuses if the signatures differ, and
// re-deriving later checks the result against the vault's on-chain viewing public key.
//
// Whose (r, s): the OWNER's, never a cosigner's (`signatureToSeed`). Here Typhoon departs from
// Veil's `signatureToRS`, which takes the trailing two felts of a longer array: a Ready (ex-Argent)
// account with a guardian returns [2, 0, owner_pk, r, s, 0, guardian_pk, r_g, s_g], and its
// guardian is usually Ready's backend, so the trailing pair is a signature that backend produced
// — it could derive every key from it, and the keys would change if the guardian were removed.

import { type BigNumberish, type RpcProvider, ec, hash, num, shortString } from "starknet";
import { findDeploymentBlock, getAgentKeyHistory } from "./chain.ts";
import { AUTH_DOMAIN_NAME, AUTH_DOMAIN_VERSION, STARKNET_DOMAIN_TYPE_HASH, STARKNET_MESSAGE } from "./constants.ts";
import { CURVE_ORDER, derivePublicKey, poseidon } from "./crypto.ts";
import { TyphoonError } from "./guardrails.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const hex = (x: bigint): string => num.toHex(x);
const ss = (s: string): bigint => BigInt(shortString.encodeShortString(s));

export const HALF_CURVE_ORDER = CURVE_ORDER / 2n;
/** Guard against a pathological hash; each round fails with p ≈ 1/2. Same bound as Veil. */
const MAX_REHASH_ROUNDS = 100_000;
/** How far `findAgentKeyIndex` looks. */
export const MAX_AGENT_KEY_INDEX = 1024;

export const KEY_TAGS = {
  OWNER: ss("TYPHOON_OWNER_KEY:V1"),
  VIEWING: ss("TYPHOON_VIEWING_KEY:V1"),
  AGENT: ss("TYPHOON_AGENT_KEY:V1"),
  SUBMITTER: ss("TYPHOON_SUBMITTER_KEY:V1"),
} as const;

/**
 * Class of the agent's gas (submitter) account: OpenZeppelin `Account` with
 * `constructor(public_key)` and `IDeployable` (deploy_account). Declared on Starknet Sepolia; the
 * same class and address scheme (salt = public key, calldata = [public key], deployer 0) as the
 * onboarding relayer in univeil/ops/sn_setup.mjs.
 */
export const OZ_ACCOUNT_CLASS_HASH = "0x061dac032f228abef9c6626f995015233097ae253a7f72d68552db02f2971b8f";
/** STRK, the fee token the submitter account pays gas in. */
export const STRK_TOKEN = "0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d";

/** The fixed purpose string of the message. Changing it changes every vault's keys. */
export const VAULT_KEYS_PURPOSE = "Typhoon vault keys v1";
/** SNIP-12 revision 1 type of the message. Changing it changes every vault's keys. */
export const VAULT_KEYS_TYPE_HASH = BigInt(
  hash.getSelectorFromName(
    '"TyphoonVaultKeys"("purpose":"shortstring","registry":"ContractAddress","owner":"ContractAddress")',
  ),
);

export interface VaultKeysContext {
  /** "SN_SEPOLIA" / "SN_MAIN" or the chain id as a number. */
  chainId: BigNumberish;
  registry: BigNumberish;
  /** The owner's wallet address (the account that signs). */
  owner: BigNumberish;
}

/** The chain id as the felt SNIP-12 hashes: what starknet.js, and so the wallet, reads it as. */
function chainIdFelt(chainId: BigNumberish): bigint {
  if (typeof chainId !== "string") return BigInt(chainId);
  try {
    return BigInt(chainId);
  } catch {
    return ss(chainId);
  }
}

/**
 * The chain id as the wallet shows it: its name ("SN_SEPOLIA") when it has a printable one that
 * the wallet would hash back to the same felt (a name that reads as a number would not), else hex.
 */
function chainIdText(felt: bigint): string {
  try {
    const name = shortString.decodeShortString(hex(felt));
    if (/^[\x20-\x7e]+$/.test(name) && ss(name) === felt) {
      try {
        BigInt(name);
      } catch {
        return name;
      }
    }
  } catch {
    // not a short string
  }
  return hex(felt);
}

/**
 * The one typed message an owner signs to obtain the vault's keys. It MUST NOT carry a nonce,
 * timestamp or salt. SNIP-12 revision 1 in the same "Typhoon" domain as the vault's payment
 * authorizations (`auth.ts`); a different type, so neither hash can stand for the other. Typed
 * fields, so the wallet shows the purpose and chain as text and the registry and owner as
 * addresses. (Veil's viewing-key message is revision 0 with felt fields.)
 */
export function vaultKeysTypedData(c: VaultKeysContext) {
  return {
    types: {
      StarknetDomain: [
        { name: "name", type: "shortstring" },
        { name: "version", type: "shortstring" },
        { name: "chainId", type: "shortstring" },
        { name: "revision", type: "shortstring" },
      ],
      TyphoonVaultKeys: [
        { name: "purpose", type: "shortstring" },
        { name: "registry", type: "ContractAddress" },
        { name: "owner", type: "ContractAddress" },
      ],
    },
    primaryType: "TyphoonVaultKeys",
    domain: {
      name: AUTH_DOMAIN_NAME,
      version: AUTH_DOMAIN_VERSION,
      chainId: chainIdText(chainIdFelt(c.chainId)),
      revision: "1",
    },
    message: {
      purpose: VAULT_KEYS_PURPOSE,
      registry: hex(big(c.registry)),
      owner: hex(big(c.owner)),
    },
  };
}

/**
 * The SNIP-12 hash the owner's wallet signs (for checking a signature before trusting it):
 * poseidon('StarkNet Message', domain, owner, poseidon(TYPE_HASH, purpose, registry, owner)).
 * test/keys.test.ts checks it equals starknet.js's hash of `vaultKeysTypedData`.
 */
export function vaultKeysMessageHash(c: VaultKeysContext): bigint {
  const domain = poseidon([
    STARKNET_DOMAIN_TYPE_HASH,
    ss(AUTH_DOMAIN_NAME),
    BigInt(AUTH_DOMAIN_VERSION),
    chainIdFelt(c.chainId),
    1n,
  ]);
  const struct = poseidon([VAULT_KEYS_TYPE_HASH, ss(VAULT_KEYS_PURPOSE), big(c.registry), big(c.owner)]);
  return poseidon([STARKNET_MESSAGE, domain, big(c.owner), struct]);
}

/** The signature components the keys are derived from. Secret: never persist or send it. */
export interface KeySeed {
  r: bigint;
  s: bigint;
  /**
   * Which of the owner's vaults the keys are for (the registry's vault index; 0 when absent).
   * Set it with `forVault`.
   */
  vaultIndex?: bigint;
}

/** Vault indexes are the registry's `u32`. */
export const MAX_VAULT_INDEX = 2n ** 32n - 1n;

/** The same seed, for the owner's vault at `vaultIndex` (0 = the first vault). */
export function forVault(seed: KeySeed, vaultIndex: bigint | number): KeySeed {
  const v = BigInt(vaultIndex);
  if (v < 0n || v > MAX_VAULT_INDEX) throw new TyphoonError("TY_KEY_DERIVATION_FAILED", `vault index ${v}`);
  return { r: seed.r, s: seed.s, vaultIndex: v };
}

/** `[r, s]`, then the vault index for any vault but the first (see the scheme above). */
function seedFelts(seed: KeySeed): bigint[] {
  const v = seed.vaultIndex ?? 0n;
  if (v < 0n || v > MAX_VAULT_INDEX) throw new TyphoonError("TY_KEY_DERIVATION_FAILED", `vault index ${v}`);
  return v === 0n ? [seed.r, seed.s] : [seed.r, seed.s, v];
}

/** Signer-type tags that appear as the first felt of a signer entry. */
const READY_STARKNET_SIGNER = 0n; // Ready / Argent `SignerType::Starknet`
const READY_MAX_SIGNER_TYPE = 4n; // Starknet, Secp256k1, Secp256r1, Eip191, Webauthn
const BRAAVOS_STARK_SIGNER = 1n; // Braavos "Stark Signer" (type 1, followed by r, s)
/** Below this a felt is a count or a type tag, not an ECDSA r (which is ~uniform in [1, n)). */
const SMALL = 1n << 16n;

/** STARK ECDSA against an x-only public key, as `check_ecdsa_signature` (either point of x). */
export function verifyStarkSignature(messageHash: bigint, publicKey: bigint, r: bigint, s: bigint): boolean {
  const curve = ec.starkCurve;
  const x = publicKey.toString(16).padStart(64, "0");
  for (const prefix of ["02", "03"]) {
    try {
      if (curve.verify(new curve.Signature(r, s), hex(messageHash), prefix + x)) return true;
    } catch {
      // not a curve point / malformed signature: try the other point, then refuse
    }
  }
  return false;
}

/**
 * The owner's (r, s) from the shapes wallets return signatures in — never a cosigner's.
 *
 *   {r, s} | [r, s]                              one STARK signer (OZ, Braavos native, Argent
 *                                                without guardian, starknet.js `Signer`)
 *   [n, 0, owner_pk, r, s, ...cosigners]         Ready / Argent signer list, owner first; with
 *                                                `messageHash`, (r, s) must verify under owner_pk
 *   [1, r, s, ...other signers]                  Braavos, type-tagged Stark Signer first
 *   [r_owner, s_owner, r_guardian, s_guardian]   legacy Argent with a guardian (concise form)
 *
 * Anything else is refused with `TY_BAD_KEY_SIGNATURE`: in an unknown layout the pair taken could
 * be a third party's signature, from which that party could derive every key. A non-STARK owner
 * (passkey, secp256r1 hardware signer, Ethereum key) is refused too: those signers are not
 * deterministic, or not supported here.
 */
export function signatureToSeed(sig: unknown, messageHash?: bigint): KeySeed {
  const refuse = (detail: string): never => {
    throw new TyphoonError("TY_BAD_KEY_SIGNATURE", detail);
  };
  const a = sig as { r?: unknown; s?: unknown };
  let seed: KeySeed | undefined;
  if (a && typeof a === "object" && !Array.isArray(sig) && a.r !== undefined && a.s !== undefined) {
    seed = { r: BigInt(a.r as string), s: BigInt(a.s as string) };
  } else if (Array.isArray(sig)) {
    let w: bigint[] = [];
    try {
      w = sig.map((v) => BigInt(v as string));
    } catch {
      refuse("non-numeric signature");
    }
    if (w.length === 2) {
      seed = { r: w[0], s: w[1] };
    } else if (w.length >= 5 && w[0] >= 1n && w[0] < SMALL && w[1] <= READY_MAX_SIGNER_TYPE) {
      // Ready / Argent: [signer count, then per signer: type, pubkey, signature...], owner first.
      if (w[1] !== READY_STARKNET_SIGNER) refuse("the account's owner is not a STARK-key signer");
      if (w[0] === 1n && w.length !== 5) refuse(`signer list of ${w.length} felts`);
      seed = { r: w[3], s: w[4] };
      if (messageHash !== undefined && !verifyStarkSignature(messageHash, w[2], w[3], w[4])) {
        refuse("the owner's signature does not verify against the vault-keys message");
      }
    } else if (w.length >= 3 && w[0] === BRAAVOS_STARK_SIGNER && w[1] >= SMALL) {
      // Braavos: [1, r, s] for the Stark Signer, possibly followed by other signers' entries.
      seed = { r: w[1], s: w[2] };
    } else if (w.length === 4) {
      // Legacy Argent concise form with a guardian: the owner's pair comes first.
      seed = { r: w[0], s: w[1] };
    } else {
      refuse(`unrecognized ${w.length}-felt signature layout`);
    }
  }
  if (!seed) return refuse("not a signature");
  if (seed.r === 0n || seed.s === 0n) refuse("zero r or s");
  return seed;
}

/** Rehash into STRK20's canonical range 0 < k < n/2 (Veil's `viewingKeyFromSignature` loop). */
function intoRange(h: bigint): bigint {
  let k = h;
  for (let i = 0; i < MAX_REHASH_ROUNDS; i++) {
    if (k > 0n && k < HALF_CURVE_ORDER) return k;
    k = poseidon([k]);
  }
  throw new TyphoonError("TY_KEY_DERIVATION_FAILED");
}

/** The vault's owner key (secret): it signs every owner action. Never given to the agent. */
export function ownerKeyFromSeed(seed: KeySeed): bigint {
  return intoRange(poseidon([KEY_TAGS.OWNER, ...seedFelts(seed)]));
}

export interface OwnerKeys {
  ownerKey: bigint;
  ownerPublicKey: bigint;
}

export function ownerKeysFromSeed(seed: KeySeed): OwnerKeys {
  const ownerKey = ownerKeyFromSeed(seed);
  return { ownerKey, ownerPublicKey: derivePublicKey(ownerKey) };
}

export function viewingKeyFromSeed(seed: KeySeed): bigint {
  return intoRange(poseidon([KEY_TAGS.VIEWING, ...seedFelts(seed)]));
}

export function agentKeyFromSeed(seed: KeySeed, index: bigint | number): bigint {
  const i = BigInt(index);
  if (i < 0n) throw new TyphoonError("TY_KEY_DERIVATION_FAILED");
  return intoRange(poseidon([KEY_TAGS.AGENT, ...seedFelts(seed), i]));
}

export function submitterKeyFromSeed(seed: KeySeed, index: bigint | number): bigint {
  const i = BigInt(index);
  if (i < 0n) throw new TyphoonError("TY_KEY_DERIVATION_FAILED");
  return intoRange(poseidon([KEY_TAGS.SUBMITTER, ...seedFelts(seed), i]));
}

/** Counterfactual address of the OZ account with this public key (deploy_account deploys it there). */
export function submitterAddress(submitterPublicKey: BigNumberish): bigint {
  const pk = hex(big(submitterPublicKey));
  return big(hash.calculateContractAddressFromHash(pk, OZ_ACCOUNT_CLASS_HASH, [pk], 0));
}

/** What `deploy_account` needs for the submitter account. */
export function submitterDeployment(submitterPrivateKey: BigNumberish) {
  const pk = hex(derivePublicKey(big(submitterPrivateKey)));
  return {
    classHash: OZ_ACCOUNT_CLASS_HASH,
    constructorCalldata: [pk],
    addressSalt: pk,
    contractAddress: hex(submitterAddress(pk)),
  };
}

export interface SubmitterKeys {
  submitterPrivateKey: bigint;
  submitterPublicKey: bigint;
  /** The agent's own Starknet account (OZ): pays gas for settle transactions. */
  submitterAddress: bigint;
}

export function submitterKeysFromSeed(seed: KeySeed, index: bigint | number): SubmitterKeys {
  const submitterPrivateKey = submitterKeyFromSeed(seed, index);
  const submitterPublicKey = derivePublicKey(submitterPrivateKey);
  return { submitterPrivateKey, submitterPublicKey, submitterAddress: submitterAddress(submitterPublicKey) };
}

export interface AgentKeys extends SubmitterKeys {
  agentIndex: bigint;
  agentPrivateKey: bigint;
  agentPublicKey: bigint;
}

/** The agent identity at index `i`: its vault signing key and its gas account. */
export function agentKeysFromSeed(seed: KeySeed, index: bigint | number): AgentKeys {
  const agentPrivateKey = agentKeyFromSeed(seed, index);
  return {
    agentIndex: BigInt(index),
    agentPrivateKey,
    agentPublicKey: derivePublicKey(agentPrivateKey),
    ...submitterKeysFromSeed(seed, index),
  };
}

export interface VaultKeys extends AgentKeys, OwnerKeys {
  viewingKey: bigint;
  viewingPublicKey: bigint;
}

export function vaultKeysFromSeed(seed: KeySeed, agentIndex: bigint | number = 0n): VaultKeys {
  const viewingKey = viewingKeyFromSeed(seed);
  return {
    ...ownerKeysFromSeed(seed),
    viewingKey,
    viewingPublicKey: derivePublicKey(viewingKey),
    ...agentKeysFromSeed(seed, agentIndex),
  };
}

/** Anything that signs SNIP-12 typed data as the owner: starknet.js `WalletAccount`, `Account`. */
export interface TypedDataSigner {
  signMessage: (typedData: never) => Promise<unknown>;
}

/**
 * Asks the owner's wallet to sign the vault-keys message and returns the seed. With
 * `confirm: true` it signs twice and throws `TY_NONDETERMINISTIC_SIGNATURE` if the two differ —
 * use it before creating a vault, since keys that cannot be re-derived would be lost.
 */
export async function signVaultKeySeed(
  wallet: TypedDataSigner,
  c: VaultKeysContext,
  opts: { confirm?: boolean } = {},
): Promise<KeySeed> {
  const data = vaultKeysTypedData(c) as never;
  const messageHash = vaultKeysMessageHash(c);
  const seed = signatureToSeed(await wallet.signMessage(data), messageHash);
  if (opts.confirm) {
    const again = signatureToSeed(await wallet.signMessage(data), messageHash);
    if (again.r !== seed.r || again.s !== seed.s) throw new TyphoonError("TY_NONDETERMINISTIC_SIGNATURE");
  }
  return seed;
}

/**
 * Signs and derives in one step, for the owner's vault at `vaultIndex` (default 0). The returned
 * `seed` is the signature's, without the vault index: `forVault(seed, v)` gives any vault's.
 */
export async function deriveVaultKeys(
  wallet: TypedDataSigner,
  c: VaultKeysContext,
  opts: { agentIndex?: bigint | number; vaultIndex?: bigint | number; confirm?: boolean } = {},
): Promise<VaultKeys & { seed: KeySeed; vaultIndex: bigint }> {
  const seed = await signVaultKeySeed(wallet, c, opts);
  const vaultIndex = BigInt(opts.vaultIndex ?? 0n);
  return { ...vaultKeysFromSeed(forVault(seed, vaultIndex), opts.agentIndex ?? 0n), seed, vaultIndex };
}

/**
 * Throws `TY_KEYS_NOT_DERIVABLE` unless the seed reproduces the vault's on-chain viewing key. For
 * any vault but the first, pass `forVault(seed, index)`.
 */
export function assertSeedMatchesVault(seed: KeySeed, vaultViewingPublicKey: BigNumberish): void {
  if (derivePublicKey(viewingKeyFromSeed(seed)) !== big(vaultViewingPublicKey)) {
    throw new TyphoonError("TY_KEYS_NOT_DERIVABLE");
  }
}

/** The index whose agent key has public key `agentPublicKey`, or undefined. */
export function findAgentKeyIndex(
  seed: KeySeed,
  agentPublicKey: BigNumberish,
  max: number = MAX_AGENT_KEY_INDEX,
): bigint | undefined {
  const target = big(agentPublicKey);
  if (target === 0n) return undefined;
  for (let i = 0; i <= max; i++) {
    if (derivePublicKey(agentKeyFromSeed(seed, i)) === target) return BigInt(i);
  }
  return undefined;
}

/**
 * The next agent-key index to rotate to: one past the highest index among every agent key the
 * vault has ever accepted (index 0 at creation, plus every `AgentSet`), so a revoked key is never
 * re-enabled — not even after "remove agent". Rotations always take max + 1, so used indices are
 * contiguous; the scan stops after `gap` consecutive unused indices.
 */
export function nextAgentKeyIndex(
  seed: KeySeed,
  everUsedAgentPublicKeys: BigNumberish[],
  gap = 16,
): bigint {
  const used = new Set(everUsedAgentPublicKeys.map(big));
  let last = 0n; // index 0 is the creation key
  let misses = 0;
  for (let i = 1n; i <= BigInt(MAX_AGENT_KEY_INDEX) && misses < gap; i++) {
    if (used.has(derivePublicKey(agentKeyFromSeed(seed, i)))) {
      last = i;
      misses = 0;
    } else {
      misses++;
    }
  }
  return last + 1n;
}

export interface AgentKeyIndices {
  /** The index to rotate to: past every agent key the vault ever accepted. */
  next: bigint;
  /** The index of the vault's current agent key, when it was derived from this seed. */
  current?: bigint;
  /** Where the `AgentSet` scan started: the vault's creation block, or 0 if it was not found. */
  fromBlock: number;
}

/**
 * Where the vault's agent keys stand, from the chain: its `AgentSet` history, scanned from its
 * creation block (`findDeploymentBlock`, unless `fromBlock` is given; 0 if the search fails —
 * slower, never wrong), plus its current key read fresh, so a rotation whose event the node has
 * not indexed yet still counts as used. `next` is what to rotate to; indices below it other than
 * `current` belong to earlier agents (whose gas accounts the owner can sweep).
 */
export async function agentKeyIndices(
  provider: RpcProvider,
  vault: BigNumberish,
  seed: KeySeed,
  opts: { fromBlock?: number; vaultIndex?: bigint | number } = {},
): Promise<AgentKeyIndices> {
  // The vault's own keys: its index, if given, else whatever `seed` carries (`forVault`).
  if (opts.vaultIndex !== undefined) seed = forVault(seed, opts.vaultIndex);
  const fromBlock = opts.fromBlock ?? (await findDeploymentBlock(provider, vault).catch(() => undefined)) ?? 0;
  const [history, [currentKey]] = await Promise.all([
    getAgentKeyHistory(provider, vault, { fromBlock }),
    provider.callContract({ contractAddress: hex(big(vault)), entrypoint: "get_agent_public_key", calldata: [] }),
  ]);
  const next = nextAgentKeyIndex(seed, [...history, big(currentKey)]);
  return { next, current: findAgentKeyIndex(seed, currentKey, Number(next)), fromBlock };
}
