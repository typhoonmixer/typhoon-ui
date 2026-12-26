// Typhoon on BNB Chain testnet: the contracts (EVM-next/contracts) and what the owner's browser
// computes for them. The policy layout is the Cairo one (core/guardrails.ts `encodeGuardrails`),
// behind one blinding word, sealed with AES-GCM under the agent's viewing key, exactly as the BNB
// skill seals it (EVM-next/typhoon-agentic-wallet-evm/scripts/wallet.mjs). What the vault commits to
// and how records and approvals are hidden is in guardrails.js, the skill's own file.
import {
  Signature,
  Wallet,
  ZeroAddress,
  concat,
  getAddress,
  getBytes,
  hexlify,
  keccak256,
  randomBytes,
  toBeHex,
  toUtf8Bytes,
  toUtf8String,
} from "ethers"

import deployment from "../../bnb-testnet.json" with { type: "json" }
import { VAULT_KEYS_PURPOSE } from "../core/keys.ts"
import { decodeSpendState, type SpendState } from "../core/guardrails.ts"
import { decodeTradingRules, type TradingRecord } from "../core/trading.ts"
import * as codec from "./guardrails.js"

export const CHAIN_ID = 97n
export const RPC_URL = "https://bsc-testnet-rpc.publicnode.com"
export const SCAN = "https://testnet.bscscan.com"
export const REGISTRY = getAddress(deployment.registryTyphoon)
export const POOL = getAddress(deployment.pool)
export const WBNB = getAddress(deployment.token1)
/** The test dollar trades are paid in, which anyone may take from its faucet. */
export const USDC = getAddress(deployment.tokens.find((t) => t.symbol === "USDC")!.address)
/** What it and every other listed token are worth, kept from their PancakeSwap pools. */
export const MARKETS = getAddress(deployment.marketsTyphoon)
export const SKILL_SOURCE = "https://github.com/typhoonmixer/typhoon-agentic-wallet-evm/tree/main/skills/typhoon-agentic-wallet-evm"

export const REGISTRY_ABI = [
  "function vaultOf(address) view returns(address)",
  "function isVault(address) view returns(bool)",
  "function pool() view returns(address)",
  "function agentsPaused() view returns(bool)",
  "function encryptedPolicy(address) view returns(bytes)",
  "function getContacts(address) view returns(bytes32[])",
  "function createVaultSigned((address owner,address linkedWallet,address agent,bytes32 viewingCommitment,bytes32 policyCommitment,bytes32[8] name),bytes encrypted,bytes signature) returns(address)",
  "function replacePolicy(address vault,bytes32 commitment,bytes encrypted)",
  "function replacePolicySigned(address vault,bytes32 commitment,bytes encrypted,bytes32[] contacts,bytes signature)",
  "event VaultCreated(address indexed vault,address indexed owner,address indexed agent)",
  "function record(uint256 slot) view returns(uint256 salt,uint256[] words,uint256 fill)",
  "function written(uint256[] slots) view returns(bool[])",
  "function approval(uint256 slot) view returns(bytes32[4])",
  "function approvalUsed(uint256 mark) view returns(bool)",
  "function leaveApproval(uint256 slot,bytes32[4] sealed)",
  "event Settled(uint256 indexed slot)",
]
export const MARKETS_ABI = [
  "function poolOf(address) view returns(address)",
  "function updatedAt(address) view returns(uint256)",
  "function market(address token,uint256 since) view returns(tuple(uint256 mark,uint256 value,uint256 hourAgo,uint256 dailyRange,uint256 depth,bool fullDay,bool hasDepth,uint256 high))",
]
export const VAULT_ABI = [
  "function owner() view returns(address)",
  "function agent() view returns(address)",
  "function linkedWallet() view returns(address)",
  "function paused() view returns(bool)",
  "function ownerNonce() view returns(uint256)",
  "function guardrailsVersion() view returns(uint64)",
  "function guardrailsSavedAt() view returns(uint64)",
  "function policyHash() view returns(bytes32)",
  "function viewingCommitment() view returns(bytes32)",
  "function getName() view returns(bytes32[8])",
  "function setPaused(bool)",
  "function rotateAgent(address)",
  "function setName(bytes32[8])",
]
export const POOL_ABI = [
  "function programAllowed(uint256) view returns(bool)",
  "function viewingPublicKeys(uint256) view returns(uint256)",
]
export const TOKEN_ABI = [
  "function balanceOf(address) view returns(uint256)",
  "function allowance(address,address) view returns(uint256)",
  "function approve(address,uint256) returns(bool)",
  "function deposit() payable",
  "function faucet(address)",
  "function decimals() view returns(uint8)",
  "function symbol() view returns(string)",
]
export const TYPHOON_PROGRAM = deployment.typhoonProgram

/** The EIP-712 domain the registry checks owner signatures under (OwnerAuthorization.sol). */
export const DOMAIN = { name: "Typhoon", version: "1", chainId: CHAIN_ID, verifyingContract: REGISTRY }
export const CREATE_TYPES = {
  CreateVault: [
    { name: "owner", type: "address" },
    { name: "linkedWallet", type: "address" },
    { name: "agent", type: "address" },
    { name: "viewingCommitment", type: "bytes32" },
    { name: "policyCommitment", type: "bytes32" },
    { name: "name", type: "bytes32[8]" },
    { name: "encrypted", type: "bytes" },
    { name: "nonce", type: "uint256" },
  ],
}
export const POLICY_TYPES = {
  SetGuardrails: [
    { name: "vault", type: "address" },
    { name: "commitment", type: "bytes32" },
    { name: "encrypted", type: "bytes" },
    { name: "contacts", type: "bytes32[]" },
    { name: "version", type: "uint64" },
  ],
}
/** One buy the agent's rules hold back, let through (TyphoonRegistry.sol `approvalDigest`). */
export const APPROVE_TRADE_TYPES = {
  ApproveTrade: [
    { name: "vault", type: "address" },
    { name: "token", type: "address" },
    { name: "maxUsd", type: "uint256" },
    { name: "expiresAt", type: "uint256" },
    { name: "number", type: "uint256" },
  ],
}

/** The owner actions a vault checks by signature (TyphoonVault.sol), under the vault's own domain. */
export const vaultDomain = (vault: string) => ({ ...DOMAIN, verifyingContract: getAddress(vault) })
export const NAME_TYPES = { SetName: [{ name: "name", type: "bytes32[8]" }, { name: "nonce", type: "uint256" }] }
export const AGENT_TYPES = { SetAgent: [{ name: "agent", type: "address" }, { name: "nonce", type: "uint256" }] }
export const PAUSE_TYPES = { SetPaused: [{ name: "paused", type: "bool" }, { name: "nonce", type: "uint256" }] }

/** Typhoon's paymaster on BNB testnet: it settles the agent's proofs and sends a private owner's signed changes. */
export const BNB_PAYMASTER = "https://typhoon-agentic-paymaster-psi.vercel.app"

/** A private owner's signed change, sent by the paymaster so the owner's wallet never appears on-chain. */
export type OwnerRelay =
  | { action: "create"; config: Record<string, unknown>; encrypted: string; signature: string }
  | { action: "policy"; vault: string; commitment: string; encrypted: string; contacts: string[]; signature: string }
  | { action: "name"; vault: string; name: string[]; signature: string }
  | { action: "pause"; vault: string; paused: boolean; signature: string }
  | { action: "agent"; vault: string; agent: string; signature: string }
  | { action: "approval"; slot: string; sealed: string[] }

/** Sends a private owner's signed change through the paymaster; the transaction hash once it succeeded. */
export async function relayOwner(body: OwnerRelay): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BNB_PAYMASTER}/bnb/owner`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    const out = (await res.json().catch(() => ({}))) as { transactionHash?: string; error?: string }
    if (res.ok && out.transactionHash) return out.transactionHash
    if (out.error === "RELAY_BUSY" && attempt < 20) {
      await new Promise((r) => setTimeout(r, 3000))
      continue
    }
    if (res.status === 429) throw new Error("Typhoon is sending many changes right now. Try again in a few minutes.")
    if (body.action === "create") {
      if (out.error === "REFUSED") throw new Error("The network refused agent creation. Refresh Agents to check whether this account already exists.")
      throw new Error("We couldn’t confirm creation. Refresh Agents and check for this agent before trying again.")
    }
    throw new Error("Typhoon couldn’t send this change. Nothing changed; try again.")
  }
}

/** Has the paymaster bring every token's prices up to date (it isn't told who needs them). */
export async function refreshPrices(): Promise<{ transactionHash?: string }> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BNB_PAYMASTER}/bnb/prices`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
    const out = (await res.json().catch(() => ({}))) as { ok?: boolean; transactionHash?: string; error?: string }
    if (res.ok && out.ok) return out
    if (out.error !== "RELAY_BUSY" || attempt >= 10) throw new Error("Prices couldn’t be brought up to date. Try again in a minute.")
    await new Promise((r) => setTimeout(r, 3000))
  }
}

const word = (n: bigint | number | string) => toBeHex(BigInt(n), 32)
const TYPHOON = 0x545950484f4f4en // 'TYPHOON'
const MASK_248 = (1n << 248n) - 1n

// ---- Keys from the owner's one connect signature (the Starknet app's `signVaultKeySeed`) ----

/**
 * What the owner signs when connecting, as EIP-712 typed data: the same message as Starknet's
 * SNIP-12 `vaultKeysTypedData` (core/keys.ts), with the same purpose, registry and owner fields.
 * Every key of their agents comes from this signature.
 */
export const KEYS_TYPES = {
  TyphoonVaultKeys: [
    { name: "purpose", type: "string" },
    { name: "registry", type: "address" },
    { name: "owner", type: "address" },
  ],
}
export function keysTypedData(owner: string) {
  return {
    domain: { name: "Typhoon", version: "1", chainId: CHAIN_ID },
    types: KEYS_TYPES,
    message: { purpose: VAULT_KEYS_PURPOSE, registry: REGISTRY, owner: getAddress(owner) },
  }
}

/** The connect signature's (r, s), as Starknet keeps its own (saved-seed.ts). */
export function rsOf(signature: string): { r: bigint; s: bigint } {
  const sig = Signature.from(signature)
  return { r: BigInt(sig.r), s: BigInt(sig.s) }
}

/** The seed every key is derived from: keccak256(r ‖ s) of the connect signature. */
export function seedFromRS(rs: { r: bigint; s: bigint }): string {
  return keccak256(concat([toBeHex(rs.r, 32), toBeHex(rs.s, 32)]))
}

export const seedOf = (signature: string): string => seedFromRS(rsOf(signature))

const derive = (seed: string, tag: string, n: bigint = 0n) =>
  keccak256(concat([seed, word(BigInt(hexlify(toUtf8Bytes(tag)))), word(n)]))

/** The agent's viewing key: 248 bits, below half the Stark curve order as Veil requires. */
export function viewingKeyOf(seed: string): bigint {
  const k = BigInt(derive(seed, "VIEWING_KEY")) & MASK_248
  return k === 0n ? 1n : k
}

/**
 * The owner's own viewing key on Veil, from the same connect signature: its private balance, which
 * the owner deposits into and pays its agents from (as a STRK20 wallet's own privacy keys).
 */
export function ownerVeilKeyOf(root: string): bigint {
  const k = BigInt(derive(root, "OWNER_VIEWING_KEY")) & MASK_248
  return k === 0n ? 1n : k
}

/**
 * The agent's signing key of generation `n`: 0 when the agent is created, then the vault's owner
 * nonce at each key replacement (it only grows, so every generation is new).
 */
export function agentWalletOf(seed: string, n: bigint): Wallet {
  return new Wallet(derive(seed, "AGENT_KEY", n))
}

/**
 * The private owner key: owns an agent created in private mode. It only signs; the paymaster sends,
 * so the owner's wallet never appears on-chain.
 */
export function ownerWalletOf(seed: string): Wallet {
  return new Wallet(derive(seed, "OWNER_KEY"))
}

// The registry allows one vault per owner address. Keep the original private owner at
// slot zero and derive independent owners, viewing keys and signing keys for later slots.
export function privateSeed(root: string, slot: number): string {
  return slot === 0 ? root : derive(root, "PRIVATE_VAULT", BigInt(slot))
}

export const linkedSeed = (root: string) => derive(root, "LINKED_VAULT")

export async function discoverVaults(wallet: string, root: string | undefined, vaultOf: (owner: string) => Promise<string>) {
  const vaults: { address: string; seed?: string; ownerKey?: Wallet }[] = []
  const linked = getAddress(await vaultOf(wallet))
  if (linked !== ZeroAddress) vaults.push({ address: linked, seed: root && linkedSeed(root) })
  if (!root) return { vaults, nextPrivate: 0 }
  for (let slot = 0; ; slot++) {
    const seed = privateSeed(root, slot)
    const ownerKey = ownerWalletOf(seed)
    const address = getAddress(await vaultOf(ownerKey.address))
    if (address === ZeroAddress) {
      // Legacy linked vaults already use the root keys. Still look for an existing
      // private vault at zero, since the old app could create it and then hide it.
      if (slot === 0 && linked !== ZeroAddress) continue
      return { vaults, nextPrivate: slot }
    }
    vaults.push({ address, seed, ownerKey })
  }
}

/** `keccak256(abi.encode(k))`: what the vault keeps of the viewing key. */
export const viewingCommitment = (k: bigint): string => keccak256(word(k))

// ---- The policy envelope ----

async function aes(material: string, usage: KeyUsage[]): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", new Uint8Array(getBytes(material)), "AES-GCM", false, usage)
}
const policyKey = (k: bigint) => keccak256(concat([word(TYPHOON), word(0x504f4c494359n), word(k)])) // 'POLICY'

/** The vault's policy commitment, over the short form the agent's proofs are given. */
export const policyCommitment = (envelope: bigint[]): string => word(codec.policyHash(envelope))

/** Seals Cairo policy words under the viewing key: [commitment, iv ‖ ciphertext ‖ tag]. */
export async function sealPolicy(k: bigint, words: bigint[]): Promise<{ commitment: string; encrypted: string; envelope: bigint[] }> {
  const envelope = [BigInt(hexlify(randomBytes(31))), ...words]
  const commitment = policyCommitment(envelope)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new Uint8Array(getBytes(commitment)) },
    await aes(policyKey(k), ["encrypt"]),
    new Uint8Array(getBytes(concat(envelope.map(word))))
  )
  return { commitment, encrypted: hexlify(concat([iv, new Uint8Array(sealed)])), envelope }
}

/** Opens the vault's sealed policy: its Cairo words (without the blinding word). */
export async function openPolicy(k: bigint, commitment: string, encrypted: string): Promise<bigint[]> {
  const bytes = getBytes(encrypted)
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: new Uint8Array(bytes.slice(0, 12)), additionalData: new Uint8Array(getBytes(commitment)) },
    await aes(policyKey(k), ["decrypt"]),
    new Uint8Array(bytes.slice(12))
  )
  const data = new Uint8Array(plain)
  if (data.length % 32 !== 0 || data.length < 35 * 32) throw new Error("TY_GUARDRAILS_BAD_LEN")
  const envelope: bigint[] = []
  for (let i = 0; i < data.length; i += 32) envelope.push(BigInt(hexlify(data.slice(i, i + 32))))
  if (policyCommitment(envelope) !== commitment) throw new Error("TY_POLICY")
  return envelope.slice(1)
}

// ---- The agent's records ----
//
// As on Starknet, each transaction writes one encrypted record in a slot of its own. Nothing on-chain
// ties a slot to its agent: this tab computes the slots from the viewing key.

/** The key Veil's pool hands the registry for this vault: as secret as the viewing key it hashes. */
export const identityKeyOf = (k: bigint, vault: string): bigint => codec.identityKey(vault, k, REGISTRY)

/** The slot of the agent's transaction `index` (0 the first). */
export const slotOf = (identityKey: bigint, index: bigint): bigint => codec.slotOf(identityKey, CHAIN_ID, index)

/** What an agent's record says: its spending, and its trading while trading rules are in force. */
export interface AgentRecord {
  state: SpendState
  trading?: TradingRecord
}

/** Transaction `index`'s record, opened and checked. */
export function openRecord(identityKey: bigint, index: bigint, salt: bigint, masked: bigint[]): AgentRecord {
  const words = codec.openRecord(identityKey, CHAIN_ID, index, salt, masked)
  const state = decodeSpendState(words.slice(0, codec.COUNTERS))
  if (words.length === codec.COUNTERS) return { state }
  const { ruleWords, ...book } = codec.decodeBook(words.slice(codec.COUNTERS))
  return { state, trading: { ...book, rules: decodeTradingRules(ruleWords).rules } }
}

// ---- The owner's approvals of buys the trading rules hold back ----

/** How long one counts: the agent buys right after it, and prices move. */
export const APPROVAL_SECONDS = 30n * 60n

/** The owner's approvals of this agent, in order; the last place found free is `free`. */
export async function readApprovals(
  identityKey: bigint,
  sealed: (slot: bigint) => Promise<string[]>,
  used: (mark: bigint) => Promise<boolean>
): Promise<{ approvals: { token: bigint; maxUsd: bigint; expiresAt: bigint; used: boolean }[]; free: bigint }> {
  const approvals: { token: bigint; maxUsd: bigint; expiresAt: bigint; used: boolean }[] = []
  for (let from = 0n; ; from += 8n) {
    const batch = await Promise.all(
      Array.from({ length: 8 }, async (_, i) => {
        const n = from + BigInt(i)
        const words = (await sealed(codec.approvalSlot(identityKey, CHAIN_ID, n))).map(BigInt)
        if (words[0] === 0n) return null
        const open = codec.openApproval(identityKey, CHAIN_ID, n, words)
        return open ? { ...open, used: await used(codec.approvalMark(identityKey, CHAIN_ID, n)) } : undefined
      })
    )
    const end = batch.indexOf(null)
    for (const a of end < 0 ? batch : batch.slice(0, end)) if (a) approvals.push(a)
    if (end >= 0) return { approvals, free: from + BigInt(end) }
  }
}

/** Approval `n` of a buy of `token` for up to `maxUsd`, signed, as it is left for the agent. */
export async function sealTradeApproval(
  identityKey: bigint,
  n: bigint,
  a: { vault: string; token: bigint; maxUsd: bigint; expiresAt: bigint },
  sign: (message: Record<string, unknown>) => Promise<string>
): Promise<{ slot: string; sealed: string[] }> {
  const token = getAddress(toBeHex(a.token, 20))
  const signature = Signature.from(
    await sign({ vault: getAddress(a.vault), token, maxUsd: a.maxUsd, expiresAt: a.expiresAt, number: n })
  )
  const sealed = codec.sealApproval(identityKey, CHAIN_ID, n, { ...a, r: signature.r, s: signature.s, v: signature.v })
  return { slot: word(codec.approvalSlot(identityKey, CHAIN_ID, n)), sealed: sealed.map(word) }
}

/**
 * How many payments the agent made. Slots are written in order, so probe further and further, then
 * narrow. `written(indices)` says which are taken.
 */
export async function paymentCount(written: (indices: bigint[]) => Promise<boolean[]>): Promise<bigint> {
  let low = 0n
  let high = 1n << 32n
  let probe = Array.from({ length: 33 }, (_, i) => (1n << BigInt(i)) - 1n)
  for (;;) {
    const taken = await written(probe)
    const free = taken.indexOf(false)
    if (free !== 0) low = probe[(free < 0 ? probe.length : free) - 1] + 1n
    if (free >= 0) high = probe[free]
    if (low >= high) return low
    const step = (high - low + 31n) / 32n
    probe = []
    for (let i = low; i < high; i += step) probe.push(i)
  }
}

// ---- The agent's name and avatar (vault `setName`, bytes32[8]) and the recipients' names ----

const nameKey = (seed: string) => derive(seed, "AGENT_NAME")

/** The profile string ("Name␟01") sealed into eight full words: iv ‖ AES-GCM(length ‖ text ‖ padding). */
export async function sealName(seed: string, profile: string): Promise<string[]> {
  const text = toUtf8Bytes(profile)
  if (text.length > 211) throw new Error("NAME_TOO_LONG")
  // iv (12) ‖ ciphertext (228) ‖ tag (16) fills the eight words exactly.
  const plain = new Uint8Array(228)
  plain[0] = text.length
  plain.set(text, 1)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(nameKey(seed), ["encrypt"]), plain))
  const all = getBytes(concat([iv, sealed]))
  return Array.from({ length: 8 }, (_, i) => hexlify(all.slice(32 * i, 32 * i + 32)))
}

/** The profile string, or undefined for a vault without a name (or not sealed with this seed). */
export async function openName(seed: string, words: string[]): Promise<string | undefined> {
  const all = getBytes(concat(words))
  if (all.every((b) => b === 0)) return undefined
  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, await aes(nameKey(seed), ["decrypt"]), all.slice(12))
    )
    return toUtf8String(plain.slice(1, 1 + plain[0]))
  } catch {
    return undefined
  }
}

const contactMask = (k: bigint, salt: string, i: number) =>
  BigInt(keccak256(concat([word(k), word(0x434f4e5441435453n), salt, word(i)]))) // 'CONTACTS'

/** Each listed wallet's name (31 bytes at most), masked under the viewing key: [salt, name words…]. */
export function sealContacts(k: bigint, names: string[]): string[] {
  if (names.every((n) => !n)) return []
  const salt = hexlify(randomBytes(32))
  return [
    salt,
    ...names.map((n, i) => {
      const bytes = toUtf8Bytes(n)
      if (bytes.length > 31) throw new Error("NAME_TOO_LONG")
      const plain = BigInt(hexlify(concat([bytes, new Uint8Array(32 - bytes.length)])))
      return word(plain ^ contactMask(k, salt, i))
    }),
  ]
}

export function openContacts(k: bigint, words: string[]): string[] {
  if (words.length < 2) return []
  const [salt, ...rest] = words
  return rest.map((w, i) => {
    const bytes = getBytes(word(BigInt(w) ^ contactMask(k, salt, i)))
    const end = bytes.indexOf(0)
    try {
      return toUtf8String(end < 0 ? bytes : bytes.slice(0, end))
    } catch {
      return ""
    }
  })
}

/** The agent's private setup file for the BNB skill (its `setup.secret.json`). */
export function setupFile(p: { agentKey: string; viewingKey: bigint; owner: string; vault?: string; creationTx?: string }): string {
  return JSON.stringify(
    {
      agentKey: p.agentKey,
      viewingKey: toBeHex(p.viewingKey, 31),
      vaultOwner: getAddress(p.owner),
      ...(p.vault ? { vault: getAddress(p.vault) } : {}),
      ...(p.creationTx ? { creationTx: p.creationTx } : {}),
      rpcUrl: RPC_URL,
      deployment: "bnb-testnet.json",
      sponsor: true,
    },
    null,
    2
  )
}
