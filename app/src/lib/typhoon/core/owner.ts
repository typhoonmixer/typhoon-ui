// The human side: keys, encrypted guardrails, and the owner's signed calls.
//
// Encrypting the guardrails needs only the vault's PUBLIC viewing key: the browser picks a fresh
// r, publishes R.x and encrypts with S = r·K (STRK20-style ECDH). Whoever holds k decrypts with
// S = k·R: the guardrails derive, to enforce them inside the proof, and the agent, to know its
// limits (`decryptGuardrails` in ./limits.ts).
//
// The vault's owner is a key, not a wallet: `ownerKeyFromSeed` (./keys.ts) derives it from the
// owner's connect signature. Every owner call below carries its signature, so any account — the
// owner's wallet, or a paymaster — can submit it, and none of them is recorded.

import { type BigNumberish, type Call, ec, hash, num } from "starknet";
import { approvalCall, approvalMessage, approvalSlot } from "./approvals.ts";
import { ownerActionHash } from "./auth.ts";
import { type EncryptedGuardrails, serializeEncryptedGuardrails } from "./chain.ts";
import { OWNER_ACTIONS } from "./constants.ts";
import { type Contact, type ShoppingProfile, checkContacts, encryptContactsWords } from "./contacts.ts";
import {
  derivePublicKey,
  encryptGuardrailsWords,
  guardrailsCommitment,
  randomFelt,
  randomScalar,
  sharedX,
} from "./crypto.ts";
import { type Guardrails, encodeGuardrails } from "./guardrails.ts";
import { encryptAgentName } from "./name.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const hex = (x: bigint): string => num.toHex(x);

// The vault's keys are not random: they are derived from one SNIP-12 signature of the owner's
// wallet (`deriveVaultKeys` in ./keys.ts), so they can always be re-derived from the wallet.
// `randomScalar` below is only for per-write ephemeral secrets.

export interface EncryptGuardrailsParams {
  /** The vault's owner public key (bound into the commitment). */
  owner: BigNumberish;
  /** `vault.get_viewing_public_key()`. */
  vaultViewingPublicKey: BigNumberish;
  guardrails: Guardrails;
  /**
   * Names for the allowed recipients ("john" → 0x…), so the agent can be told whom to pay by name.
   * Each must name an address in `guardrails.recipients`. Saved with the guardrails.
   */
  contacts?: Contact[];
  /**
   * The owner's shopping profile for real-world purchases (delivery address, receipt email):
   * saved with the names, so the agent reads it but cannot change it.
   */
  profile?: ShoppingProfile;
  /** Fresh per write; generated when omitted. Never reuse. */
  ephemeralSecret?: bigint;
  salt?: bigint;
}

/** The guardrails as `set_guardrails` stores them, and the recipient names saved with them. */
export type EncryptedGuardrailsWithContacts = EncryptedGuardrails & { contacts: bigint[] };

export function encryptGuardrails(p: EncryptGuardrailsParams): EncryptedGuardrailsWithContacts {
  const r = p.ephemeralSecret ?? randomScalar();
  const salt = p.salt ?? randomFelt();
  const plaintext = encodeGuardrails(p.guardrails);
  const contacts = checkContacts(p.contacts ?? [], p.guardrails.recipients);
  const shared = sharedX(r, big(p.vaultViewingPublicKey));
  return {
    ephemeralPubkey: derivePublicKey(r),
    salt,
    commitment: guardrailsCommitment(shared, salt, big(p.owner), plaintext),
    ciphertext: encryptGuardrailsWords(plaintext, shared, salt),
    contacts: encryptContactsWords(contacts, shared, salt, p.profile),
  };
}

/**
 * Address `TyphoonRegistry.create_vault(owner_public_key, …)` deploys the vault at. The salt is
 * the owner public key, but the address also commits to the constructor calldata — including the
 * viewing and agent public keys and the encrypted name — so it is only known once those are.
 */
export function computeVaultAddress(p: {
  registry: BigNumberish;
  vaultClassHash: BigNumberish;
  ownerPublicKey: BigNumberish;
  /** The owner's wallet for a linked vault; 0 or absent for a private one. */
  ownerAddress?: BigNumberish;
  pool: BigNumberish;
  viewingPublicKey: BigNumberish;
  agentPublicKey: BigNumberish;
  /** `encryptAgentName`'s output, as sent to `create_vault`. */
  encryptedName: BigNumberish[];
}): bigint {
  const calldata = [
    p.ownerPublicKey,
    p.ownerAddress ?? 0n,
    p.registry,
    p.pool,
    p.viewingPublicKey,
    p.agentPublicKey,
    BigInt(p.encryptedName.length),
    ...p.encryptedName,
  ].map((x) => hex(big(x)));
  return big(
    hash.calculateContractAddressFromHash(
      hex(big(p.ownerPublicKey)),
      hex(big(p.vaultClassHash)),
      calldata,
      hex(big(p.registry)),
    ),
  );
}

/** `[r, s]`: the owner key's signature over an owner action (`ownerActionHash`). */
export function signOwnerAction(
  ownerPrivateKey: BigNumberish,
  p: { chainId: BigNumberish; target: BigNumberish; action: bigint; nonce: BigNumberish; params: BigNumberish[] },
): [string, string] {
  const sig = ec.starkCurve.sign(hex(ownerActionHash(p)), hex(big(ownerPrivateKey)));
  return [hex(sig.r), hex(sig.s)];
}

/** A signature list as Cairo's `Span<felt252>`: its length, then the felts. */
const span = (sig: string[]): string[] => [hex(BigInt(sig.length)), ...sig];

/** What every owner call needs: the chain and the vault's owner key (secret, browser-only). */
export interface OwnerKeyContext {
  chainId: BigNumberish;
  ownerPrivateKey: BigNumberish;
}

/** What a vault action needs on top: the vault and its `get_owner_nonce`. */
export interface VaultActionContext extends OwnerKeyContext {
  vault: BigNumberish;
  nonce: BigNumberish;
}

function vaultCall(c: VaultActionContext, entrypoint: string, action: bigint, params: bigint[]): Call {
  const signature = signOwnerAction(c.ownerPrivateKey, {
    chainId: c.chainId,
    target: c.vault,
    action,
    nonce: c.nonce,
    params,
  });
  return {
    contractAddress: hex(big(c.vault)),
    entrypoint,
    calldata: [...params.map(hex), ...span(signature)],
  };
}

/** `Array<Call>` as Cairo serializes it (what `execute` signs and takes). */
function serializeCalls(calls: Call[]): bigint[] {
  const out: bigint[] = [BigInt(calls.length)];
  for (const c of calls) {
    const inner = ((c.calldata as BigNumberish[] | undefined) ?? []).map(big);
    out.push(big(c.contractAddress), big(hash.getSelectorFromName(c.entrypoint)), BigInt(inner.length), ...inner);
  }
  return out;
}

/**
 * The owner's calls, each signed with the vault's owner key. Submit them from any account (a
 * paymaster keeps the owner's wallet out of it): the contracts check the key, not the caller.
 */
export const ownerCalls = {
  /**
   * Creates the vault owned by `ownerPrivateKey`'s public key (one vault per owner key), with the
   * agent's name encrypted under that key (`encryptAgentName`; pass `encryptedName` to reuse one).
   * Private by default. With `ownerAddress` (the owner's wallet) the vault is linked: it records
   * that wallet publicly as its owner, and only that wallet may send this call.
   */
  createVault(
    c: OwnerKeyContext & {
      registry: BigNumberish;
      ownerAddress?: BigNumberish;
      viewingPublicKey: BigNumberish;
      agentPublicKey: BigNumberish;
      name: string;
      encryptedName?: bigint[];
    },
  ): Call {
    const encryptedName = c.encryptedName ?? encryptAgentName(c.ownerPrivateKey, c.name);
    const ownerAddress = big(c.ownerAddress ?? 0n);
    const params = [ownerAddress, big(c.viewingPublicKey), big(c.agentPublicKey), BigInt(encryptedName.length), ...encryptedName];
    const signature = signOwnerAction(c.ownerPrivateKey, {
      chainId: c.chainId,
      target: c.registry,
      action: OWNER_ACTIONS.CREATE_VAULT,
      nonce: 0n,
      params,
    });
    return {
      contractAddress: hex(big(c.registry)),
      entrypoint: "create_vault",
      calldata: [hex(derivePublicKey(big(c.ownerPrivateKey))), ...params.map(hex), ...span(signature)],
    };
  },
  /**
   * The wallet's calls that pay Typhoon's fee (`getAgentFee`) for the vault `ownerPublicKey` will
   * create, straight to the treasury: the registry takes it (`pay_creation_fee`) after the
   * wallet approves it. `create_vault` needs it while the fee is not zero.
   */
  payCreationFee(c: { registry: BigNumberish; ownerPublicKey: BigNumberish; fee: { token: BigNumberish; amount: BigNumberish } }): Call[] {
    const amount = big(c.fee.amount);
    return [
      {
        contractAddress: hex(big(c.fee.token)),
        entrypoint: "approve",
        calldata: [hex(big(c.registry)), hex(amount & ((1n << 128n) - 1n)), hex(amount >> 128n)],
      },
      { contractAddress: hex(big(c.registry)), entrypoint: "pay_creation_fee", calldata: [hex(big(c.ownerPublicKey))] },
    ];
  },
  /** Sets `vault`'s guardrails; `version` is `getGuardrailsVersion(vault)`, the one replaced. */
  setGuardrails(
    c: OwnerKeyContext & {
      registry: BigNumberish;
      vault: BigNumberish;
      /** `encryptGuardrails`' output; its `contacts` (the recipient names) are signed and saved with it. */
      encrypted: EncryptedGuardrails & { contacts?: bigint[] };
      version: BigNumberish;
    },
  ): Call {
    const guardrails = serializeEncryptedGuardrails(c.encrypted);
    const contacts = c.encrypted.contacts ?? [];
    const params = [big(c.vault), ...guardrails, BigInt(contacts.length), ...contacts];
    const signature = signOwnerAction(c.ownerPrivateKey, {
      chainId: c.chainId,
      target: c.registry,
      action: OWNER_ACTIONS.SET_GUARDRAILS,
      nonce: c.version,
      params,
    });
    return {
      contractAddress: hex(big(c.registry)),
      entrypoint: "set_guardrails",
      calldata: [...params.map(hex), ...span(signature)],
    };
  },
  /**
   * Approves one real-world purchase through the service wallet `wallet`: the owner key's
   * signature of it, stored as approval `n` (`readApprovals`' `free`), where the guardrails derive
   * finds it. Anyone may submit it; only the owner key's signature makes it count.
   */
  approvePurchase(
    c: OwnerKeyContext & {
      registry: BigNumberish;
      viewingKey: bigint;
      wallet: bigint;
      n: bigint;
      maxUsdc: bigint;
      expiresAt: bigint;
      intentHash: bigint;
    },
  ): Call {
    const message = approvalMessage({ ...c });
    const sig = ec.starkCurve.sign(hex(message), hex(big(c.ownerPrivateKey)));
    return approvalCall(c.registry, approvalSlot(c.viewingKey, c.wallet, c.n), {
      maxUsdc: c.maxUsdc,
      expiresAt: c.expiresAt,
      intentHash: c.intentHash,
      signatureR: sig.r,
      signatureS: sig.s,
    });
  },
  /** Renames the agent: the new name, encrypted under the owner key. */
  setName(c: VaultActionContext & { name: string }): Call {
    const encrypted = encryptAgentName(c.ownerPrivateKey, c.name);
    const signature = signOwnerAction(c.ownerPrivateKey, {
      chainId: c.chainId,
      target: c.vault,
      action: OWNER_ACTIONS.SET_NAME,
      nonce: c.nonce,
      params: encrypted,
    });
    return {
      contractAddress: hex(big(c.vault)),
      entrypoint: "set_name",
      calldata: [...span(encrypted.map(hex)), ...span(signature)],
    };
  },
  setAgent(c: VaultActionContext & { agentPublicKey: BigNumberish }): Call {
    return vaultCall(c, "set_agent", OWNER_ACTIONS.SET_AGENT, [big(c.agentPublicKey)]);
  },
  pause(c: VaultActionContext): Call {
    return vaultCall(c, "pause", OWNER_ACTIONS.PAUSE, []);
  },
  unpause(c: VaultActionContext): Call {
    return vaultCall(c, "unpause", OWNER_ACTIONS.UNPAUSE, []);
  },
  /** Public calls made from the vault, e.g. approving the pool before shielding funds. */
  vaultExecute(c: VaultActionContext & { calls: Call[] }): Call {
    return vaultCall(c, "execute", OWNER_ACTIONS.EXECUTE, serializeCalls(c.calls));
  },
  /** Replaces the vault's class: only with the registry's vault class (`get_vault_class_hash`), or the vault refuses `TY_VAULT_CLASS_NOT_ALLOWED`. */
  upgrade(c: VaultActionContext & { classHash: BigNumberish }): Call {
    return vaultCall(c, "upgrade", OWNER_ACTIONS.UPGRADE, [big(c.classHash)]);
  },
};
