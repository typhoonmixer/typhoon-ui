// Constants shared with the Cairo contracts (contracts/src/{crypto,guardrails,vault}.cairo).
// A change on either side must be mirrored on the other; test/vectors.test.ts pins both.
import { hash, shortString } from "starknet";
const ss = (s) => BigInt(shortString.encodeShortString(s));
const typeHash = (s) => BigInt(hash.getSelectorFromName(s));
/** Domain-separation tags (STRK20's `<NAME>:V<VERSION>` template). */
export const TAGS = {
    AGENT_NAME: ss("TYPHOON_AGENT_NAME:V1"),
    GUARDRAILS_ENC: ss("TYPHOON_GUARDRAILS_ENC:V1"),
    GUARDRAILS_COMMIT: ss("TYPHOON_GUARDRAILS_CMT:V1"),
    CONTACTS_ENC: ss("TYPHOON_CONTACTS_ENC:V1"),
    CONTACTS_COMMIT: ss("TYPHOON_CONTACTS_CMT:V1"),
    STATE_SLOT: ss("TYPHOON_STATE_SLOT:V1"),
    STATE_ENC: ss("TYPHOON_STATE_ENC:V1"),
    /** STRK20's tag for the identity key the pool hands `privacy_compute`. */
    STRK20_IDENTITY_KEY: ss("IDENTITY_KEY_TAG:V1"),
    /** STRK20's tag for a note id. */
    STRK20_NOTE_ID: ss("NOTE_ID_TAG:V1"),
    STRK20_NULLIFIER: ss("NULLIFIER_TAG:V1"),
    /** The call a bridge out's reserved note may pay. */
    RESERVATION: ss("TYPHOON_RESERVATION:V1"),
    /** Where the owner's approval of a real-world purchase is stored, keyed by the viewing key. */
    APPROVAL_SLOT: ss("TYPHOON_APPROVAL_SLOT:V1"),
    /** The index of the first approval for a service wallet that may still be used. */
    APPROVAL_FLOOR: ss("TYPHOON_APPROVAL_FLOOR:V1"),
    /** The secret an approval's signed message starts with (so its signature links to no vault). */
    APPROVAL_SECRET: ss("TYPHOON_APPROVAL_SECRET:V1"),
    /** The hash of the purchase (the cart) an approval is for. */
    PURCHASE_INTENT: ss("TYPHOON_PURCHASE_INTENT:V1"),
    /** The agent's Laso seed and its wallet per service (app: core/evm.ts). */
    LASO_SEED: ss("TYPHOON_LASO_SEED:V1"),
    LASO_WALLET: ss("TYPHOON_LASO_WALLET:V1"),
};
export const GUARDRAILS_VERSION = 6n;
/** The previous version, still read: version 6 without the real-world services. */
export const GUARDRAILS_V5 = 5n;
/** Version 6 with the trading rules after the services (trading.js). */
export const GUARDRAILS_V7 = 7n;
/** Real-world services (Laso products) the owner may allow at once. */
export const MAX_SERVICES = 8;
/** Felts per service: its kind, its wallet, its max per purchase, its max without approval. */
export const SERVICE_LEN = 4;
/** EVM addresses (a service wallet on Base) are 20 bytes. */
export const EVM_ADDRESS_BOUND = 2n ** 160n;
/** Base's CCTP domain: the only chain a service wallet is paid on. */
export const BASE_CCTP_DOMAIN = 6;
/** Approvals the derive looks at past the first one that may still be used. */
export const MAX_APPROVAL_SCAN = 8;
/** The most approval slots the derive reads (used and expired ones are passed over uncounted). */
export const MAX_APPROVAL_READS = 64;
export const MAX_TOKEN_RULES = 4;
/** Addresses the owner may list (version 4; versions 2 and 3 held 8). */
export const MAX_RECIPIENTS = 100;
/** Words of the owner's shopping profile (delivery address, receipt email), 31 bytes each. */
export const MAX_PROFILE_WORDS = 16;
/** Felts the registry keeps for recipient names (and, after them, the shopping profile). */
export const CONTACTS_MAX_LEN = 1 + 2 * MAX_RECIPIENTS + 2 * MAX_PROFILE_WORDS;
/** UTF-8 bytes in a recipient's name (one felt). */
export const MAX_CONTACT_NAME_BYTES = 31;
/** STRK20 adapters (DeFi protocols) the owner may let the agent call. */
export const MAX_PROTOCOLS = 12;
/** Recipients in versions 2 and 3, at a fixed place with zero padding. */
export const LEGACY_MAX_RECIPIENTS = 8;
/** Version 2 (no limits for all tokens): 40 felts. Still decoded, for vaults of older registries. */
export const GUARDRAILS_V2_LEN = 6 + 3 * MAX_TOKEN_RULES + 1 + LEGACY_MAX_RECIPIENTS + 1 + MAX_PROTOCOLS; // 40
/** Version 3 appends the limits for all tokens, in USDC: per transaction, per window. */
export const GUARDRAILS_V3_LEN = GUARDRAILS_V2_LEN + 2; // 42
/**
 * Version 4: header, token rules, protocols, limits for all tokens, then the recipient count and
 * only the recipients (no padding). This is its length with no recipient.
 */
export const GUARDRAILS_FIXED_LEN = 6 + 3 * MAX_TOKEN_RULES + 1 + MAX_PROTOCOLS + 2 + 1; // 34
/** Version 6 with the longest recipient list and every service. */
export const GUARDRAILS_MAX_LEN = GUARDRAILS_FIXED_LEN + 2 * MAX_RECIPIENTS + 1 + SERVICE_LEN * MAX_SERVICES + 44; // 311, with trading rules for 12 tokens
/** Version 2 spend records (no USDC total): 10 felts. */
export const STATE_V2_LEN = 2 + 2 * MAX_TOKEN_RULES; // 10
export const STATE_LEN = STATE_V2_LEN + 1; // 11
/** The limits for all tokens are in USDC base units: 6 decimals ($1 = 1_000_000). */
export const USDC_DECIMALS = 6;
export const FLAG_ALLOW_WITHDRAW = 1n;
export const FLAG_ENFORCE_ALLOWLIST = 2n;
/** Tag of an owner action: what the vault's owner key signs (`ownerActionHash`). */
export const OWNER_ACTION_TAG = ss("TYPHOON_OWNER_ACTION:V1");
/** Owner actions, as `TyphoonRegistry` / `TyphoonVault` name them. */
export const OWNER_ACTIONS = {
    CREATE_VAULT: ss("create_vault"),
    SET_GUARDRAILS: ss("set_guardrails"),
    SET_AGENT: ss("set_agent"),
    PAUSE: ss("pause"),
    UNPAUSE: ss("unpause"),
    APPROVE_PURCHASE: ss("approve_purchase"),
    EXECUTE: ss("execute"),
    UPGRADE: ss("upgrade"),
    SET_NAME: ss("set_name"),
};
/** The encrypted agent name in a vault: a salt and 7 masked words (`./name.ts`). */
export const NAME_LEN = 8;
/** Signature roles: the first felt of a vault signature. */
export const ROLE_OWNER = ss("owner");
export const ROLE_AGENT = ss("agent");
/** SNIP-12 revision 1 authorization, as `TyphoonVault::authorization_hash` builds it. */
export const AUTH_DOMAIN_NAME = "Typhoon";
export const AUTH_DOMAIN_VERSION = "1";
export const STARKNET_DOMAIN_TYPE_HASH = typeHash('"StarknetDomain"("name":"shortstring","version":"shortstring","chainId":"shortstring","revision":"shortstring")');
export const AUTHORIZATION_TYPE_HASH = typeHash('"TyphoonAuthorization"("Vault":"ContractAddress","Pool":"ContractAddress","Role":"shortstring","Actions":"felt")');
export const STARKNET_MESSAGE = ss("StarkNet Message");
/** Blocks the STRK20 sequencer wants between a proof's base block and submission. */
export const PROVING_BLOCK_LAG = 10;
/** Field and curve constants. */
export const FELT_PRIME = 2n ** 251n + 17n * 2n ** 192n + 1n;
export const U128_MAX = 2n ** 128n - 1n;
export const U64_MAX = 2n ** 64n - 1n;
export const U32_MAX = 2n ** 32n - 1n;
