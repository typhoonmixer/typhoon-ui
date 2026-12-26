// Typhoon session store. A faithful port of the original app's logic (src/main.ts):
// same wallet connect, registry reads, owner calls and encryption; keys are signature-derived.
// The vault's keys (viewing key, agent key) are derived from one SNIP-12 signature of the owner's
// wallet (@typhoon/sdk keys.ts). The signature and the keys live only in this tab's memory and
// can be re-derived at any time by signing the same message again.
// Network config comes from the connected wallet's chain plus built-in deployments.
// One wallet may own several vaults (one per agent, numbered 0, 1, 2… in the registry). The pages
// show the selected one; every vault's keys come from the same one signature (`forVault`).

import { type AvatarCode, cleanAgentLabel, decodeProfile, defaultAvatar, encodeProfile } from "../agent-profile.ts"
import {
  type EncryptedGuardrails,
  type KeySeed,
  TyphoonError,
  TyphoonReader,
  type VaultInfo,
  type AgentKeys,
  TransactionUnconfirmedError,
  agentKeyIndices,
  agentKeysFromSeed,
  assertSeedMatchesVault,
  GENESIS_STATE,
  type Limits,
  computeIdentityKey,
  computeLimits,
  confirmTransaction,
  decryptGuardrails,
  decryptContacts,
  type Contact,
  decryptAgentRecord,
  stateSlotId,
  encryptGuardrails,
  findAgentKeyIndex,
  forVault,
  getAgentFee,
  getPoolPublicKey,
  isCreationFeePaid,
  ownerCalls,
  ownerKeysFromSeed,
  decryptAgentName,
  signVaultKeySeed,
  STRK_TOKEN,
  type VaultActionContext,
  vaultKeysFromSeed,
  viewingKeyFromSeed,
} from "./core/index.ts"
import { derivePublicKey } from "./core/crypto.ts"
import * as React from "react"
import { toast } from "sonner"
import {
  type Call,
  constants,
  type ProviderInterface,
  RpcProvider,
  WalletAccount,
} from "starknet"

import {
  chainLabel,
  deploymentFor,
  forgetLegacySettings,
  hexChainId,
  type NetworkConfig,
  normalizeChainId,
  paymasterUrl,
  proverUrl,
} from "./deployments"
import { ownerSignedOnly, relay } from "./paymaster"
// The funding flow (and the STRK20 SDK it loads) is fetched only when the owner adds funds.
import { FundError, tokenBalance, walletRefusal, type FundStep } from "./fund"
import { heldDeposits, waitingAmount } from "./held-deposit"

/** One token the agent holds privately, with the decimals to show it in. */
export interface AgentBalance {
  token: bigint
  amount: bigint
  decimals: number
}
import { formatUnits, parseUnits } from "@/lib/units"
import { download, setupFileName, short } from "./format"
import { type Draft, defaultDraft, draftToContacts, draftToGuardrails, draftToProfile, guardrailsToDraft } from "./guardrails"
import { type AgentTx, readAgentTxs } from "./history"
import { bridgeOutAdapter, findKnownToken, networkProtocols } from "./networks"
import { decodeCairoString, parseDecimals } from "./token"
import { navigate, parsePage } from "@/lib/router"
import { handoffEnv } from "./handoff"
import { lasoSeedFromSeed, serviceWalletAddress } from "./core/evm.ts"
import {
  type ApprovalRequest,
  type FoundApproval,
  intentHash,
  readApprovals,
} from "./core/approvals.ts"
import { decryptProfile } from "./core/contacts.ts"
import {
  PENDING_NONE,
  TRADE_APPROVAL_WALLET,
  type TradeApprovalRequest,
  type TradingRules,
  type TradingView,
  effectiveRules,
  freshRecord,
  fullyAppliesAt,
  tradeIntentHash,
  tradingView,
} from "./core/trading.ts"
import { serviceByKind } from "./core/services.ts"
import { readProvider } from "./rpc"
import { SEED_PREFIX, readSeed, writeSeed } from "./saved-seed"
import { type ReceiptEvent, savedGuardrailsFor } from "./receipts"

forgetLegacySettings()

export type StatusKey =
  | "connect"
  | "trading"
  | "approve"
  | "vault"
  | "guardrails"
  | "controls"
  | "keys"
  | "details"
  | "fund"
/** What the app has read from a token's own contract (never typed by the owner). */
export type TokenLookup =
  | { state: "loading" }
  | { state: "ok"; decimals: number; symbol?: string }
  | { state: "error" }
export type Status = { kind: "pending" | "ok" | "err"; text: string }
/** Display-only log of what happened in this tab (never persisted, never sent anywhere). */
export interface ActivityEntry {
  id: number
  at: Date
  label: string
  kind: "ok" | "err" | "info"
  detail?: string
  hash?: string
  /** Which of the owner's agents it was about (its name when it happened), if any. */
  agent?: string
}
export type AgentAction = "pause" | "unpause" | "rotate-agent" | "remove-agent"

/** Minimal wallet surface. get-starknet and starknet.js pin different types-js versions. */
type WalletLike = {
  request: (call: { type: string; params?: unknown }) => Promise<unknown>
  on: (event: string, handler: (...args: never[]) => void) => void
  off: (event: string, handler: (...args: never[]) => void) => void
  provider?: unknown
  chainId?: string
}
type WalletProvider = Parameters<typeof WalletAccount.connect>[1]

/** One of the owner's vaults, as the vault picker lists it. */
/** How an agent is tied to its owner: not at all on-chain, or publicly to their wallet. */
export type AgentMode = "private" | "linked"

export interface VaultEntry {
  /** Its number in the registry (0 for the first). */
  index: number
  address: bigint
  /** The display name never includes the encrypted profile’s avatar suffix. */
  label: string
  avatar?: AvatarCode
  hasAgent: boolean
  paused: boolean
  /** True for a linked agent: its vault records the owner's wallet publicly (compliance mode). */
  linked: boolean
  /** How many times its guardrails were set (0 = never): what `get_guardrails_version` returns. */
  guardrailsVersion: bigint
}

/** The trading agent as the Trading page shows it. */
export interface TradingSnapshot {
  view: TradingView
  /** The rules the owner saved last, when they differ from those in force (a looser change waiting). */
  saved?: TradingRules
  /** When the saved rules apply in full (seconds), while they wait. */
  appliesAt?: bigint
  /** True before the agent's first trade under these rules. */
  fresh: boolean
  /** When it was read (seconds) and its last transaction. */
  now: bigint
  lastAt: bigint
  /** Each held token's mark time, to say how recent its price is. */
  markedAt: Record<string, bigint>
}

export interface Session {
  account?: WalletAccount
  wallet?: WalletLike
  readProvider?: RpcProvider
  owner?: bigint
  /** Every vault the owner has in this registry, by number. */
  vaults?: VaultEntry[]
  /** The number of the vault the pages show. */
  vaultIndex?: number
  /** True while the Vault page shows "create another vault" for a wallet that has vaults. */
  creatingVault?: boolean
  vault?: bigint
  info?: VaultInfo
  version?: bigint
  encrypted?: EncryptedGuardrails
  /** The recipient names saved with the guardrails, encrypted (`get_contacts`). */
  contacts?: bigint[]
  currentBlock?: bigint
  viewingKey?: bigint
  /** The wallet signature is present but cannot open this vault's private data. */
  viewingKeyError?: string
  /**
   * The owner's vault-keys signature (r, s): re-derives every key of every vault (with
   * `forVault`). Tab memory only.
   */
  seed?: KeySeed
  /**
   * What this browser saved for the connected wallet (`readViewCache`): each agent's viewing key and
   * public owner key. It opens the agents for reading without a signature; it holds no key that
   * can move funds or change anything.
   */
  viewCache?: ViewCache
  /** The vault's viewing key as registered in the STRK20 pool (0 = not registered yet). */
  poolPublicKey?: bigint
  /** The current agent identity (its access key), once derived in this tab. */
  agent?: AgentKeys
  /** The agent's private balance per token (its unspent STRK20 notes); undefined until read. */
  balances?: AgentBalance[]
  /** True when the private balance couldn't be read. */
  balancesFailed?: boolean
  /**
   * What the agent has used of its guardrails and what's left, as of the latest block: the saved
   * guardrails applied to its latest spend record (both decrypted with the viewing key).
   */
  limits?: Limits
  /** Decimals of each token with a limit (by hex address), to show the limits in whole tokens. */
  limitDecimals?: Record<string, number>
  /**
   * Where the trading agent stands (the Trading page), read with the limits: its trading record
   * under the rules in force, at the marks the registry kept. Undefined without trading rules.
   */
  trading?: TradingSnapshot
  /** The selected vault's next free spend-record slot, found so far (the scan resumes from it). */
  spendNext?: bigint
  /** The agent's transactions read so far, newest first; undefined until read. */
  history?: AgentTx[]
  /** True when the history couldn't be read. */
  historyFailed?: boolean
  /** The guardrails version decrypted into the draft (saved rules shown to the owner). */
  guardrailsShown?: bigint
  /** The block the vault was deployed in: where its AgentSet history starts. */
  vaultBlock?: number
  handoff?: string
  /**
   * What Typhoon's operator has announced: a scheduled registry update (from `readyAt`, seconds)
   * and the brake on every agent's payments. Undefined for a registry without these views.
   */
  registryState?: RegistryState
  draft: Draft
  /** True once the owner edited the selected vault's guardrails draft without saving it. */
  draftDirty?: boolean
  /**
   * True only while the draft is exactly the saved guardrails: decrypted from chain with the
   * vault's viewing key, or what this tab just saved. A fresh draft is not "what's saved".
   */
  draftSaved?: boolean
}
export interface RegistryState {
  pendingUpgrade?: { classHash: bigint; readyAt: bigint }
  agentsPaused: boolean
}

export interface TyphoonState {
  settings: NetworkConfig
  /**
   * The selected agent's wallet on Base for a real-world service (`SERVICES`), once the connect
   * signature is in this tab (undefined otherwise: `openServiceWallets` asks for it).
   */
  serviceWallet: (kind: number) => string | undefined
  /** Asks the wallet for the connect signature when this tab has none, to show the service wallets. */
  openServiceWallets: () => Promise<void>
  /**
   * Approves one real-world purchase for one of the owner's agents: signs it with that agent's
   * owner key (no wallet popup once the tab has the connect signature) and saves it through the
   * paymaster. True once it is on-chain.
   */
  approvePurchase: (request: ApprovalRequest) => Promise<boolean>
  /**
   * Approves one buy the trading rules held back (the agent's link): up to its amount, of that
   * token, once, for a short time. Signed like a purchase approval; true once it is on-chain.
   */
  approveTrade: (request: TradeApprovalRequest) => Promise<boolean>
  /**
   * The Trading page's controls, saved as a change to the saved guardrails (one wallet signature):
   * "ask" makes every buy need the owner's OK (tighter: at once); "restart" lifts the drawdown stop
   * (looser: after the cool-off). Only from the saved rules, with no other unsaved change.
   */
  changeTrading: (change: "ask" | "restart") => Promise<boolean>
  /** Reads the trading agent's standing again (`session.trading`). */
  refreshTrading: () => Promise<void>
  /**
   * The approvals the agent of `vault` can still see for service `kind` (from the oldest that may
   * still count), read with that agent's viewing key; undefined until the agents are open.
   */
  readPurchaseApprovals: (vault: bigint, kind: number) => Promise<FoundApproval[] | undefined>
  session: Readonly<Session>
  connected: boolean
  /** True when a wallet is connected to a chain Typhoon has no deployment on. */
  unsupportedNetwork: boolean
  /** True while the first registry read after connecting is in flight. */
  loading: boolean
  /**
   * True when connected but the agents aren't open yet: they are found from the connect
   * signature (nothing on-chain names the wallet), so without it none can be listed.
   */
  locked: boolean
  /** Asks the wallet for that one signature and lists the agents. */
  unlock: () => Promise<void>
  /** True after a reload while the wallet used last is being reconnected (nothing to ask the owner). */
  restoring: boolean
  /** Disconnects the wallet and forgets what this browser saved for it. */
  disconnectWallet: () => Promise<void>
  switching: boolean
  status: Partial<Record<StatusKey, Status>>
  activity: ActivityEntry[]
  busy: Partial<Record<StatusKey, boolean>>
  /** Starts reading this token's decimals and symbol from its contract (once per token). */
  lookupToken: (address: string) => void
  /** What was read for this token so far, if anything was asked. */
  tokenLookup: (address: string) => TokenLookup | undefined
  /** What to call a token: its name from the list, else the symbol read from it, else a plain fallback. */
  tokenName: (address: string) => string
  /**
   * Whether Typhoon can price this token in USDC (the registry has a price feed for it), so the
   * limits for all tokens cover it. Undefined until read (the first call starts the read).
   */
  isPriced: (address: bigint) => boolean | undefined
  /** Edits the guardrails draft. `seed` marks a default filled in by the app, not an owner edit. */
  updateDraft: (fn: (d: Draft) => void, opts?: { seed?: boolean }) => void
  connectWallet: () => Promise<void>
  switchToMainnet: () => Promise<void>
  refresh: () => Promise<void>
  /**
   * Creates the owner's next agent in one go: its vault and access key, then private payments
   * turned on, with STRK for its fees (one wallet transaction).
   */
  /**
   * `mode`: "private" (nothing names the wallet) or "linked" (the vault records the wallet
   * publicly as its owner; only the agent's activity stays private). Fixed for good.
   */
  createVault: (label?: string, mode?: AgentMode, avatar?: AvatarCode) => Promise<void>
  /** Where creating an agent stands (undefined when none is running or shown). */
  creation?: CreateProgress
  /** Clears a finished or failed creation from the page. */
  clearCreation: () => void
  /** Shows another of the owner's vaults on every page. */
  selectVault: (index: number) => Promise<void>
  /** Pauses or resumes one vault's agent, whichever vault the pages show. */
  setVaultPaused: (index: number, paused: boolean) => Promise<void>
  /** Opens (or closes) the "create another vault" form on the Vault page. */
  setCreatingVault: (on: boolean) => void
  /** Saves the name and avatar together using the existing encrypted name call. */
  saveAgentProfile: (index: number, label: string, avatar: AvatarCode) => Promise<boolean>
  /** The selected vault's agent name. */
  vaultLabel: string
  /** Re-sign the vault-keys message and regenerate agent.env (Typhoon never stores them; the agent does). */
  recoverKeys: () => Promise<void>
  /** Derive the current agent's keys in this tab to show its details, without regenerating agent.env. */
  loadAgent: () => Promise<void>
  /** Reads the agent's history: new transactions, or the page before the oldest shown. */
  readHistory: (older?: boolean) => Promise<void>
  /** True while the history is being read. */
  historyReading: boolean
  saveGuardrails: () => Promise<void>
  /** Where the current funding stands (undefined when none is running or shown). */
  funding?: FundProgress
  /**
   * Moves `amount` (typed, in tokens) of `token` from the owner's wallet into the agent's private balance.
   * The first time only deposits into the owner's own private balance, so that nothing shows whose agent
   * it is: `heldDeposit` then waits, and calling this again sends it to the agent.
   */
  /** `publicly`: the owner accepted that the deposit links their wallet to the agent. */
  fundAgent?: (token: bigint, amount: string, publicly?: boolean) => Promise<void>
  /** What waits in the owner's private balance to be sent to the agent, in tokens ("12.5"). */
  heldDeposit?: (token: bigint) => string | undefined
  /** Leaves that deposit in the owner's own private balance instead. */
  keepDeposit?: (token: bigint) => void
  /** How much of `token` the connected wallet holds, in tokens ("12.5"); undefined if unreadable. */
  walletBalance?: (token: bigint) => Promise<string | undefined>
  /** Puts free test tokens in the owner's wallet, once a day (BNB Chain testnet). */
  takeTestTokens?: (token: bigint) => Promise<void>
  /** Whether wallet deposits are available on this network. */
  canFund: boolean
  /** Clears a finished or failed funding from the page. */
  clearFunding?: () => void
  agentControl: (action: AgentAction) => Promise<void>
  hideHandoff: () => void
}

/** The agent an operation runs for: the page shows only the selected agent's, under its name. */
interface ForAgent {
  vault: bigint
  agent: string
}

export type FundProgress = ForAgent &
  (
    | { state: "running"; step: FundStep; publicly?: boolean }
    | { state: "done"; amount: string; symbol: string }
    /** `canGoPublic`: the wallet can't deposit privately, so the page offers a public deposit. */
    | { state: "error"; message: string; canGoPublic?: boolean }
  )

/** Creating an agent: `created` once its vault exists (a failure after that leaves the agent). */
export type CreateProgress = { index: number; agent: string; avatar: AvatarCode; vault?: bigint } & (
  | { state: "running"; step: FundStep }
  | { state: "done" }
  | { state: "error"; message: string; created: boolean }
)


const Ctx = React.createContext<TyphoonState | undefined>(undefined)
/** The same pages on another chain: BNB Chain testnet's store (bnb/store.tsx) provides this too. */
export const TyphoonContext = Ctx

const emptyConfig = (chainId = ""): NetworkConfig => ({
  chainId,
  registry: "",
  pool: "",
  rpcUrl: "",
})

// One session object for the tab's lifetime. React re-renders through a version counter.
let settings: NetworkConfig = emptyConfig()
const session: Session = { draft: defaultDraft() }
let version = 0
let activity: ActivityEntry[] = []
// What was read from tokens' contracts, per chain and token (tab memory only).
const tokenLookups = new Map<string, TokenLookup>()
// Whether the registry can price a token in USDC (for the limits for all tokens), per registry
// and token: true / false once read, "loading" meanwhile (tab memory only).
const priceFeeds = new Map<string, boolean | "loading">()
// ---- What this browser remembers about the wallet ----

/** The wallet last connected here (its id): what the page reconnects to after a reload. */
const LAST_WALLET_KEY = "typhoon.wallet.last"
/**
 * Saved viewing keys: typhoon.viewkeys.<chain>.<wallet address as 0x + 64 hex digits>. Only what
 * reads an agent's private balance and history (its viewing key) and the public key that finds
 * it. Never the signature itself, nor any owner, agent or fee-account key: those can move funds
 * or change rules, so a signature is asked again before each of those actions.
 */
const VIEW_KEYS_PREFIX = "typhoon.viewkeys."

function readLastWallet(): string | undefined {
  try {
    return localStorage.getItem(LAST_WALLET_KEY) || undefined
  } catch {
    return undefined
  }
}

function writeLastWallet(id: string | undefined): void {
  try {
    if (id) localStorage.setItem(LAST_WALLET_KEY, id)
    else localStorage.removeItem(LAST_WALLET_KEY)
  } catch {
    // Blocked storage: the wallet is not reconnected after a reload.
  }
}

/** True from page load until the last wallet is reconnected (or found unavailable). */
let restoring = readLastWallet() !== undefined
let restoreStarted = false

interface ViewCacheVault {
  index: number
  ownerPublicKey: bigint
  viewingKey: bigint
}
interface ViewCache {
  vaults: ViewCacheVault[]
  /**
   * The public owner key the next agent would be made under. Finding an agent under it means one
   * was made somewhere else, so the saved list is out of date. It lets a wallet with no agent yet
   * be remembered too.
   */
  next: bigint
}

const paddedAddress = (a: bigint): string => "0x" + a.toString(16).padStart(64, "0")

function viewCacheKey(owner: bigint): string {
  return VIEW_KEYS_PREFIX + normalizeChainId(settings.chainId) + "." + paddedAddress(owner)
}

/** The keys saved for this wallet on this chain and registry, or nothing (an unusable entry is dropped). */
function readViewCache(owner: bigint): ViewCache | undefined {
  if (!settings.registry) return undefined
  const key = viewCacheKey(owner)
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return undefined
    try {
      const saved = JSON.parse(raw)
      if (
        saved?.v !== 2 ||
        saved.owner !== paddedAddress(owner) ||
        BigInt(saved.registry) !== BigInt(settings.registry) ||
        !Array.isArray(saved.vaults) ||
        typeof saved.next !== "string"
      )
        throw new Error("unusable")
      const vaults = (saved.vaults as { index: unknown; ownerPublicKey: unknown; viewingKey: unknown }[]).map(
        (e, i) => {
          if (e.index !== i || typeof e.ownerPublicKey !== "string" || typeof e.viewingKey !== "string")
            throw new Error("unusable")
          return { index: i, ownerPublicKey: BigInt(e.ownerPublicKey), viewingKey: BigInt(e.viewingKey) }
        }
      )
      return { vaults, next: BigInt(saved.next) }
    } catch {
      localStorage.removeItem(key)
      return undefined
    }
  } catch {
    return undefined
  }
}

/** Saves the viewing key and public owner key of the owner's first `count` agents (maybe none). */
function saveViewCache(owner: bigint, seed: KeySeed, count: number): void {
  const key = viewCacheKey(owner)
  try {
    const vaults = []
    for (let i = 0; i < count; i++) {
      const s = forVault(seed, i)
      vaults.push({
        index: i,
        ownerPublicKey: "0x" + ownerKeysFromSeed(s).ownerPublicKey.toString(16),
        viewingKey: "0x" + viewingKeyFromSeed(s).toString(16),
      })
    }
    const next = JSON.stringify({
      v: 2,
      owner: paddedAddress(owner),
      registry: "0x" + BigInt(settings.registry).toString(16),
      vaults,
      next: "0x" + ownerKeysFromSeed(forVault(seed, count)).ownerPublicKey.toString(16),
    })
    if (localStorage.getItem(key) !== next) localStorage.setItem(key, next)
  } catch {
    // Blocked storage: the signature is asked again after a reload.
  }
}

/** Forgets this wallet's saved keys on this chain. */
function forgetViewCache(owner: bigint): void {
  try {
    localStorage.removeItem(viewCacheKey(owner))
  } catch {
    // Ignore.
  }
}

/** The connect signature saved in this browser (./saved-seed.ts) for this wallet, chain and registry. */
function readSavedSeed(owner: bigint): KeySeed | undefined {
  if (!settings.registry) return undefined
  try {
    return readSeed(localStorage, normalizeChainId(settings.chainId), settings.registry, owner)
  } catch {
    return undefined
  }
}

function saveSeed(owner: bigint, seed: KeySeed): void {
  if (!settings.registry) return
  try {
    writeSeed(localStorage, normalizeChainId(settings.chainId), settings.registry, owner, seed)
  } catch {
    // Blocked storage: the signature is asked again after a reload.
  }
}

/** Thrown when the signature saved in this browser isn't the one the wallet gives: it is dropped. */
const SAVED_SEED_MISMATCH = "TY_SAVED_SIGNATURE_MISMATCH"

/** The connect signature for this tab, saved in this browser for the connected wallet. */
/** Each vault's service wallet addresses, by signature: secp256k1 keys to derive, once. */
const serviceWallets = new WeakMap<KeySeed, Map<string, string>>()
function serviceWalletOf(seed: KeySeed, index: number, kind: number): string {
  let cache = serviceWallets.get(seed)
  if (!cache) serviceWallets.set(seed, (cache = new Map()))
  const key = `${index}:${kind}`
  let address = cache.get(key)
  if (!address) cache.set(key, (address = serviceWalletAddress(lasoSeedFromSeed(forVault(seed, index)), kind)))
  return address
}

function rememberSeed(seed: KeySeed): void {
  session.seed = seed
  if (session.owner !== undefined) saveSeed(session.owner, seed)
}

/** Forgets this wallet's saved keys and signature on every chain. */
function forgetViewKeys(owner: bigint): void {
  try {
    const suffix = "." + paddedAddress(owner)
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i)
      if (k && (k.startsWith(VIEW_KEYS_PREFIX) || k.startsWith(SEED_PREFIX)) && k.endsWith(suffix)) localStorage.removeItem(k)
    }
  } catch {
    // Ignore.
  }
}

/**
 * The owner's agents found from the saved public owner keys, in order. `stale` when the list no
 * longer matches the chain (an agent was made elsewhere, or a saved one is gone): then the saved
 * keys can't be trusted to list everything and the signature is needed again.
 */
async function vaultsFromViewCache(
  r: TyphoonReader,
  view: ViewCache
): Promise<{ addresses: bigint[]; stale: boolean }> {
  const [found, later] = await Promise.all([
    Promise.all(view.vaults.map((v) => r.getVault(v.ownerPublicKey))),
    r.getVault(view.next),
  ])
  const end = found.findIndex((a) => a === 0n)
  return { addresses: end === -1 ? found : found.slice(0, end), stale: later !== 0n || end !== -1 }
}

let walletUnsub: (() => void) | undefined
/** The owner who declined the keys signature at connect: not asked again until they connect again. */
let unlockDeclined: bigint | undefined
/** The vault whose spending is being read (one read at a time). */
let limitsReading: bigint | undefined
/** The vault whose private balance is being read (one read at a time). */
let balancesReading: bigint | undefined
/** The vault whose history is being read (one read at a time). */
let historyReading: bigint | undefined
/** Agent transactions read per page of the history. */
const HISTORY_PAGE = 20n
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const force = () => {
  version++
  listeners.forEach((l) => l())
}

const log = (e: Omit<ActivityEntry, "id" | "at">) => {
  // Tagged with the agent the pages show, unless the entry names one ("" = about no agent).
  const agent =
    e.agent ??
    (session.vault !== undefined ? vaultName(session.vaultIndex ?? 0) : "")
  activity = [
    {
      ...e,
      agent: agent || undefined,
      id: activity.length + 1,
      at: new Date(),
    },
    ...activity,
  ]
  force()
}

/** A funding failure in plain words: the reason when it is ours, else what to do next. */
function fundErrorText(e: unknown): string {
  if (e instanceof Error && e.name === "FundError") return e.message
  if (e instanceof TransactionUnconfirmedError)
    return "We sent it but couldn’t confirm it yet. Check your wallet’s activity before trying again."
  switch (walletRefusal(e)) {
    case "cancelled":
      return "You cancelled the request in your wallet."
    case "unsupported":
      return "This wallet doesn’t support STRK20 deposits. Use a compatible wallet or a private transfer."
    case "unregistered":
      return "Register your wallet with STRK20 first."
    case "short":
      return "Your wallet takes its fee from your private balance, which is too low. Add some STRK to your wallet’s private balance, then try again."
    case "leak":
      return "Your wallet refused this to protect your privacy. Try again later, or send a private transfer from your wallet instead."
    default:
      return "The deposit could not be confirmed. Check your wallet activity before trying again."
  }
}

function errorText(e: unknown): string {
  if (e instanceof TyphoonError) return e.message
  return e instanceof Error ? e.message : String(e)
}

function isProvider(x: unknown): x is ProviderInterface {
  return (
    !!x &&
    typeof x === "object" &&
    typeof (x as ProviderInterface).getBlockNumber === "function"
  )
}

/**
 * Provider to hand WalletAccount.connect: the app's own read node. A wallet's built-in node is
 * often a rate-limited public one; it is used only when the app has none for this chain.
 */
function connectProvider(
  wallet: WalletLike | undefined,
  rpcUrl: string
): ProviderInterface | { nodeUrl: string } | undefined {
  if (rpcUrl) return readProvider(rpcUrl)
  if (wallet && isProvider(wallet.provider)) return wallet.provider
  if (
    wallet &&
    wallet.provider &&
    typeof wallet.provider === "object" &&
    "nodeUrl" in wallet.provider
  ) {
    const nodeUrl = (wallet.provider as { nodeUrl?: unknown }).nodeUrl
    if (typeof nodeUrl === "string" && nodeUrl) return { nodeUrl }
  }
  return undefined
}

function rpc(): RpcProvider {
  if (session.account) return session.account.provider
  if (session.readProvider) return session.readProvider
  if (settings.rpcUrl) return readProvider(settings.rpcUrl)
  throw new Error("Typhoon can’t reach Starknet on this network right now")
}

async function requestChainId(
  wallet: WalletLike,
  account?: WalletAccount
): Promise<string> {
  try {
    const id = await wallet.request({ type: "wallet_requestChainId" })
    if (id !== undefined && id !== null && String(id) !== "") return String(id)
  } catch {
    // Fall through to other sources.
  }
  try {
    if (account) {
      const id = await account.provider.getChainId()
      if (id) return String(id)
    }
  } catch {
    // Fall through.
  }
  if (wallet.chainId) return String(wallet.chainId)
  return ""
}

/** The browser-local key for the owner's vault names and selection, per chain and registry. */
function vaultStoreKey(kind: "names" | "selected"): string | undefined {
  if (session.owner === undefined || !settings.registry) return undefined
  return `typhoon.vault-${kind}:${settings.chainId}:${BigInt(settings.registry).toString(16)}:${session.owner.toString(16)}`
}

function readStored<T>(kind: "names" | "selected"): T | undefined {
  const key = vaultStoreKey(kind)
  if (!key) return undefined
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? undefined : (JSON.parse(raw) as T)
  } catch {
    return undefined
  }
}

function writeStored(kind: "names" | "selected", value: unknown): void {
  const key = vaultStoreKey(kind)
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Blocked storage: names and selection last for this tab only.
  }
}

export function defaultVaultLabel(index: number): string {
  return `Agent ${index + 1}`
}

function cachedProfile(index: number) {
  const stored = readStored<Record<string, string>>("names")?.[index]
  return decodeProfile(typeof stored === "string" ? stored : "")
}

function vaultName(index: number): string {
  return session.vaults?.find((entry) => entry.index === index)?.label ||
    cachedProfile(index).label || defaultVaultLabel(index)
}

// Cache the entire serialized value. The 40-character limit applies only to the display name.
function cacheProfile(index: number, stored: string): void {
  const names = readStored<Record<string, string>>("names") ?? {}
  if (stored) names[index] = stored
  else delete names[index]
  writeStored("names", names)
}

/** A failure while creating an agent, in plain words. */
function createErrorText(e: unknown, created: boolean): string {
  const text = e instanceof Error ? e.message : String(e)
  // A plain-words reason from the funding code (like a wallet short of STRK) is shown as is.
  if (e instanceof Error && e.name === "FundError" && /STRK/.test(text)) return text
  if (/reject|cancel|denied|abort/i.test(text))
    return created
      ? "You cancelled the last approval in your wallet."
      : "Nothing was created: you cancelled in your wallet."
  if (text.includes(SAVED_SEED_MISMATCH))
    return "The signature saved in this browser didn’t match your wallet’s, so it was cleared. Nothing was created. Try again."
  if (/TY_NONDETERMINISTIC_SIGNATURE/.test(text))
    return "Your wallet signs differently each time, so it can’t hold an agent safely. Try another wallet."
  if (/TY_CREATION_FEE_UNPAID/.test(text))
    return "The agent fee wasn’t paid, so nothing was created. Try again."
  if (/TY_VAULT_EXISTS/.test(text))
    return "Another tab created an agent at the same time. Refresh the page and try again."
  if (e instanceof TransactionUnconfirmedError)
    return "We sent it but couldn’t confirm it yet. Check your wallet’s activity before trying again."
  if (/wallet disconnected/i.test(text))
    return "Your wallet disconnected while creating the agent. Nothing was created. Reconnect your wallet and try again."
  if (/switched to a different account/i.test(text))
    return "Your wallet switched to another account. Nothing was created. The page now shows that account; try again."
  if (/too many/i.test(text))
    return "Too many agents were created in a short time. Nothing was created. Try again later."
  if (/relay couldn.t be reached|fetch|network|timeout|HTTP|ECONN/i.test(text))
    return "We couldn’t reach Typhoon’s sending service. Nothing was created. Check that it is running, then try again."
  if (/relay couldn.t send it/i.test(text))
    return "Typhoon’s sending service refused to create the agent, so nothing was created. Try again in a few minutes."
  return created
    ? "The last setup step didn’t go through."
    : "Something went wrong and nothing was created. Try again in a moment."
}

/** Forgets everything about the selected vault (not the owner's signature, nor the vault list). */
function clearSelectedVault(): void {
  session.vault = undefined
  session.info = undefined
  session.version = undefined
  session.encrypted = undefined
  session.contacts = undefined
  session.handoff = undefined
  session.poolPublicKey = undefined
  session.viewingKey = undefined
  session.agent = undefined
  session.guardrailsShown = undefined
  session.balances = undefined
  session.balancesFailed = undefined
  session.limits = undefined
  session.trading = undefined
  session.spendNext = undefined
  session.history = undefined
  session.historyFailed = undefined
  session.vaultBlock = undefined
  session.draft = defaultDraft(settings)
  session.draftDirty = false
  session.draftSaved = false
}

function clearVaultState(): void {
  session.registryState = undefined
  session.vaults = undefined
  session.vaultIndex = undefined
  session.creatingVault = undefined
  session.vault = undefined
  session.info = undefined
  session.version = undefined
  session.encrypted = undefined
  session.contacts = undefined
  session.currentBlock = undefined
  session.handoff = undefined
  session.poolPublicKey = undefined
  session.viewingKey = undefined
  session.seed = undefined
  session.viewCache = undefined
  session.agent = undefined
  session.guardrailsShown = undefined
  session.balances = undefined
  session.balancesFailed = undefined
  session.limits = undefined
  session.trading = undefined
  session.spendNext = undefined
  session.history = undefined
  session.historyFailed = undefined
  session.vaultBlock = undefined
}

function applyChain(raw: string): NetworkConfig | null {
  const id = normalizeChainId(raw)
  const dep = id ? deploymentFor(id) : null
  settings = dep ?? emptyConfig(id)
  if (!dep) clearVaultState()
  force()
  return dep
}

async function ownerFromWallet(
  wallet: WalletLike,
  account?: WalletAccount,
  silent = false
): Promise<bigint | undefined> {
  if (account?.address) return BigInt(account.address)
  try {
    const accounts = await wallet.request({
      type: "wallet_requestAccounts",
      params: { silent_mode: silent },
    })
    const first = Array.isArray(accounts) ? accounts[0] : undefined
    if (typeof first === "string" && first) return BigInt(first)
  } catch {
    // Ignore.
  }
  return undefined
}

export function TyphoonProvider({ children }: { children: React.ReactNode }) {
  React.useSyncExternalStore(subscribe, () => version)
  const [status, setStatusState] = React.useState<
    Partial<Record<StatusKey, Status>>
  >({})
  const [funding, setFunding] = React.useState<FundProgress | undefined>(
    undefined
  )
  const [creation, setCreation] = React.useState<CreateProgress | undefined>(
    undefined
  )
  const [busy, setBusy] = React.useState<Partial<Record<StatusKey, boolean>>>(
    {}
  )
  const [loading, setLoading] = React.useState(false)
  const [switching, setSwitching] = React.useState(false)

  const reader = () => new TyphoonReader(rpc(), settings.registry)

  const setStatus = (key: StatusKey, text: string, kind: Status["kind"]) =>
    setStatusState((s) => ({ ...s, [key]: { kind, text } }))

  /** The account the wallet will sign with, asked of the wallet itself (no prompt). */
  async function signingAccount(): Promise<bigint | undefined> {
    try {
      const accounts = await session.wallet?.request({
        type: "wallet_requestAccounts",
        params: { silent_mode: true },
      })
      const first = Array.isArray(accounts) ? accounts[0] : undefined
      if (typeof first === "string" && first) return BigInt(first)
    } catch {
      // Fall back to the last account the wallet announced.
    }
    return session.account?.address
      ? BigInt(session.account.address)
      : undefined
  }

  /** Follows the wallet to another account: the page shows that account and its vault. */
  async function adoptAccount(next: bigint): Promise<void> {
    if (session.owner === next) return
    session.owner = next
    clearVaultState()
    session.viewCache = readViewCache(next)
    force()
    await refresh()
    await unlockAgents()
  }

  /**
   * Sends an owner transaction and reports it done only once it succeeded on-chain. It goes out
   * only from the account the page shows: if the wallet switched accounts without telling the
   * page, nothing is sent. `check` can refuse a receipt that lacks the expected effect.
   */
  async function send(
    calls: Call | Call[],
    key: StatusKey,
    label: string,
    check?: (events: readonly ReceiptEvent[]) => string | undefined,
    opts: {
      agent?: string
      /** No toasts and no in-progress text: the caller shows its own progress. */
      quiet?: boolean
      onSent?: () => void
      onConfirmed?: (receipt: { block_number?: number }) => void
      onError?: (e: unknown) => void
    } = {}
  ): Promise<boolean> {
    const loud = !opts.quiet
    if (!session.account) {
      opts.onError?.(new Error("your wallet disconnected"))
      return false
    }
    // The agent this is about, in the toasts and the activity list ("" = none).
    const agent =
      opts.agent ??
      (session.vault !== undefined ? vaultName(session.vaultIndex ?? 0) : "")
    const title = agent ? `${label} · ${agent}` : label
    setBusy((b) => ({ ...b, [key]: true }))
    const id = `tx-${key}`
    try {
      const signer = await signingAccount()
      const owner = session.owner
      if (signer !== undefined && owner !== undefined && signer !== owner) {
        await adoptAccount(signer)
        throw new Error(
          `your wallet switched to a different account than this page was showing. Nothing was sent. The page now shows the wallet’s current account.`
        )
      }
      // Calls the owner key signed go through Typhoon's paymaster when there is one, so the
      // wallet never sends them (nothing on-chain links it to the agent). Never the wallet as a
      // fallback: that would make the link the paymaster is there to avoid.
      const list = Array.isArray(calls) ? calls : [calls]
      const viaPaymaster = paymasterUrl() !== "" && ownerSignedOnly(list, settings.registry)
      if (loud) {
        const waiting = viaPaymaster ? "Sending…" : "Confirm in your wallet…"
        setStatus(key, `${label}: ${waiting.toLowerCase()}`, "pending")
        toast.loading(title, { id, description: waiting })
      }
      const transaction_hash = viaPaymaster
        ? await relay(paymasterUrl(), list)
        : (await session.account.execute(calls)).transaction_hash
      opts.onSent?.()
      if (loud) {
        setStatus(key, `${label}: waiting for confirmation…`, "pending")
        toast.loading(title, { id, description: "Waiting for confirmation…" })
      }
      const receipt = await confirmTransaction(rpc(), transaction_hash)
      const problem = check?.(receipt.events)
      if (problem) throw new Error(problem)
      if (loud) setStatus(key, `${label}: done.`, "ok")
      log({ label, kind: "ok", hash: transaction_hash, agent })
      if (loud) toast.success(`${title}: done`, { id })
      opts.onConfirmed?.(receipt as unknown as { block_number?: number })
      return true
    } catch (e) {
      opts.onError?.(e)
      if (!loud) {
        log({
          label: `${label} failed`,
          kind: "err",
          detail: errorText(e),
          agent,
        })
        return false
      }
      if (e instanceof TransactionUnconfirmedError) {
        // Sent, but its result could not be read: it may still go through, so not "failed".
        const text = `sent, but we could not confirm it. Check your wallet’s activity before trying again.`
        setStatus(key, `${label}: ${text}`, "err")
        log({
          label: `${label} not confirmed`,
          kind: "err",
          hash: e.transactionHash,
          detail: text,
          agent,
        })
        toast.error(`${title}: not confirmed`, { id, description: text })
        return false
      }
      setStatus(key, `${label} failed: ${errorText(e)}`, "err")
      log({
        label: `${label} failed`,
        kind: "err",
        detail: errorText(e),
        agent,
      })
      toast.error(`${title} failed`, { id, description: errorText(e) })
      return false
    } finally {
      setBusy((b) => ({ ...b, [key]: false }))
    }
  }

  async function refresh(): Promise<void> {
    if (session.owner === undefined) return
    if (!settings.registry) return
    try {
      const r = reader()
      session.currentBlock = BigInt(await rpc().getBlockNumber())
      try {
        const [pendingUpgrade, agentsPaused] = await Promise.all([
          r.getPendingUpgrade(),
          r.areAgentsPaused(),
        ])
        session.registryState = { pendingUpgrade, agentsPaused }
      } catch {
        // A registry deployed before these views: nothing to announce.
        session.registryState = undefined
      }
      // The owner's vaults, and the one the pages show (the last one picked in this browser).
      // Each is found from its owner key, derived from the connect signature: nothing on-chain
      // names the wallet, so without that signature there is nothing to list.
      const owner = session.owner
      // The signature saved in this browser at connect: every key is derived from it again.
      if (!session.seed) session.seed = readSavedSeed(owner)
      const seed = session.seed
      // Without a signature, the viewing keys this browser saved for the wallet open the agents.
      session.viewCache = seed ? undefined : readViewCache(owner)
      const view = session.viewCache
      if (!seed && !view) {
        if (session.vault !== undefined) clearSelectedVault()
        session.vaults = undefined
        session.vaultIndex = undefined
        session.vault = undefined
        session.info = undefined
        force()
        return
      }
      let addresses: bigint[]
      if (seed) {
        addresses = await r.getVaultsOf((v) => ownerKeysFromSeed(forVault(seed, v)).ownerPublicKey)
      } else {
        const found = await vaultsFromViewCache(r, view!)
        if (found.stale) {
          forgetViewCache(owner)
          session.viewCache = undefined
          if (session.vault !== undefined) clearSelectedVault()
          session.vaults = undefined
          session.vaultIndex = undefined
          session.vault = undefined
          session.info = undefined
          force()
          return
        }
        addresses = found.addresses
      }
      if (session.owner !== owner || session.seed !== seed) return
      if (seed) saveViewCache(owner, seed, addresses.length)
      const profileScope = vaultStoreKey("names")
      const entries = await Promise.all(
        addresses.map(async (address, index) => {
          const read = async (entrypoint: string) =>
            BigInt(
              (
                await rpc().callContract({
                  contractAddress: `0x${address.toString(16)}`,
                  entrypoint,
                  calldata: [],
                })
              )[0]
            )
          const [agentKey, paused, ownerAddress, guardrailsVersion, encryptedName] = await Promise.all([
            read("get_agent_public_key"),
            read("is_paused"),
            read("get_owner_address"),
            r.getGuardrailsVersion(address),
            r.getEncryptedName(address).catch(() => []),
          ])
          // The name saved in the vault, readable only with its owner key, wins over this
          // browser's copy.
          const name = seed
            ? decryptAgentName(ownerKeysFromSeed(forVault(seed, index)).ownerKey, encryptedName)
            : undefined
          const profile = name === undefined ? cachedProfile(index) : decodeProfile(name)
          if (name !== undefined && profileScope === vaultStoreKey("names")) cacheProfile(index, name)
          return {
            index,
            address,
            label: profile.label || defaultVaultLabel(index),
            avatar: profile.avatar,
            hasAgent: agentKey !== 0n,
            paused: paused !== 0n,
            linked: ownerAddress !== 0n,
            guardrailsVersion,
          }
        })
      )
      if (session.owner !== owner || session.seed !== seed || vaultStoreKey("names") !== profileScope) return
      session.vaults = entries
      let index = session.vaultIndex ?? readStored<number>("selected") ?? 0
      if (!Number.isInteger(index) || index < 0 || index >= addresses.length)
        index = 0
      const vault = addresses.length ? addresses[index] : undefined
      if (vault !== session.vault) clearSelectedVault()
      session.vaultIndex = vault === undefined ? undefined : index
      session.vault = vault
      if (session.vault !== undefined) {
        session.info = await r.getVaultInfo(session.vault)
        try {
          session.poolPublicKey = await getPoolPublicKey(
            rpc(),
            session.info.pool,
            session.vault
          )
        } catch {
          session.poolPublicKey = undefined
        }
        openSelected()
        session.version = await r.getGuardrailsVersion(session.vault)
        session.encrypted = session.version
          ? await r.getEncryptedGuardrails(session.vault)
          : undefined
        // A registry from before recipient names has no get_contacts: no names, then.
        session.contacts = session.version
          ? await r.getContacts(session.vault).catch(() => [])
          : undefined
        await showSavedGuardrails()
        if (session.viewingKey) void readBalances()
        if (session.viewingKey) void readLimits().then(() => readHistory())
      }
      force()
    } catch (e) {
      setStatus(
        "connect",
        `Couldn’t load your agents: ${errorText(e)}`,
        "err"
      )
      toast.error("Couldn’t load your agents", { description: errorText(e) })
    }
  }

  const unbindWallet = () => {
    walletUnsub?.()
    walletUnsub = undefined
  }

  async function attachAccount(
    wallet: WalletLike,
    dep: NetworkConfig,
    silent = false
  ): Promise<WalletAccount | undefined> {
    const p = connectProvider(wallet, dep.rpcUrl)
    if (!p) {
      setStatus(
        "connect",
        "Couldn’t reach Starknet from this wallet. Check your connection and try again.",
        "err"
      )
      return undefined
    }
    // After a reload the wallet is asked without any prompt (silent): it either answers from the
    // permission it already gave, or not at all.
    const account = await WalletAccount.connect(
      p,
      wallet as unknown as WalletProvider,
      undefined,
      undefined,
      silent
    )
    session.account = account
    session.readProvider = account.provider
    return account
  }

  async function applyWalletChain(
    raw: string,
    opts: { silent?: boolean; restore?: boolean } = {}
  ): Promise<void> {
    const dep = applyChain(raw)
    const wallet = session.wallet
    if (!wallet) return
    if (!dep) {
      session.account = undefined
      session.readProvider = undefined
      session.owner = (await ownerFromWallet(wallet, undefined, opts.restore)) ?? session.owner
      force()
      return
    }
    try {
      const account = await attachAccount(wallet, dep, opts.restore)
      session.owner = (await ownerFromWallet(wallet, account, opts.restore)) ?? session.owner
      if (session.owner !== undefined && !session.seed) session.viewCache = readViewCache(session.owner)
      force()
      if (!opts.silent) setLoading(true)
      await refresh()
    } finally {
      if (!opts.silent) setLoading(false)
    }
    // After a reload nothing is asked: the keys saved in this browser open the agents, and if
    // there are none the owner opens them with one click (Open your agents).
    if (!opts.restore) await unlockAgents()
  }

  function bindWallet(wallet: WalletLike): void {
    unbindWallet()
    const onNetwork = ((chainId?: string) => {
      void (async () => {
        const raw = chainId || (await requestChainId(wallet, session.account))
        if (
          normalizeChainId(raw) === normalizeChainId(settings.chainId) &&
          session.account
        ) {
          await refresh()
          return
        }
        log({
          label: "Network changed",
          kind: "info",
          detail: chainLabel(raw),
          agent: "",
        })
        await applyWalletChain(raw, { silent: true })
      })()
    }) as (...args: never[]) => void
    const onAccounts = ((accounts?: string[]) => {
      void (async () => {
        const first = accounts?.[0]
        if (!first) {
          session.account = undefined
          session.owner = undefined
          session.readProvider = undefined
          clearVaultState()
          force()
          return
        }
        await adoptAccount(BigInt(first))
      })()
    }) as (...args: never[]) => void
    wallet.on("networkChanged", onNetwork)
    wallet.on("accountsChanged", onAccounts)
    walletUnsub = () => {
      try {
        wallet.off("networkChanged", onNetwork)
      } catch {
        // Some wallets don't implement off.
      }
      try {
        wallet.off("accountsChanged", onAccounts)
      } catch {
        // Ignore.
      }
    }
  }

  async function connectWallet(): Promise<void> {
    setBusy((b) => ({ ...b, connect: true }))
    try {
      unlockDeclined = undefined
      const { connect } = await import("@starknet-io/get-starknet")
      const wallet = await connect({ modalMode: "alwaysAsk" })
      if (!wallet) return
      writeLastWallet(wallet.id)
      const w = wallet as unknown as WalletLike
      session.wallet = w
      bindWallet(w)
      const raw = await requestChainId(w)
      setStatusState((s) => ({ ...s, connect: undefined }))
      await applyWalletChain(raw)
      if (session.owner !== undefined) {
        log({
          label: "Wallet connected",
          kind: "info",
          detail: short(session.owner),
          agent: "",
        })
        toast.success("Wallet connected", { description: short(session.owner) })
        // The landing page once connected is the list of the owner's agents; a wallet connected
        // from any other page stays where it is.
        if (settings.registry && parsePage(window.location.hash) === "overview")
          navigate("agents")
      }
    } catch (e) {
      setStatus("connect", `Could not connect: ${errorText(e)}`, "err")
      toast.error("Could not connect", { description: errorText(e) })
    } finally {
      setBusy((b) => ({ ...b, connect: false }))
    }
  }

  /** After a reload: reconnects the wallet used last, without asking the owner anything. */
  async function restoreWallet(): Promise<void> {
    if (restoreStarted) return
    restoreStarted = true
    const last = readLastWallet()
    if (!last) return
    try {
      const { connect } = await import("@starknet-io/get-starknet")
      // The wallet's extension can load a moment after the page: look again for a few seconds.
      let found: WalletLike | undefined
      for (const wait of [0, 300, 700, 1200, 2000, 3000]) {
        if (wait) await new Promise<void>((done) => setTimeout(done, wait))
        if (session.wallet) return
        const w = await connect({ modalMode: "neverAsk" }).catch(() => null)
        if (w && w.id === last) {
          found = w as unknown as WalletLike
          break
        }
      }
      if (!found || session.wallet) return
      session.wallet = found
      bindWallet(found)
      const raw = await requestChainId(found)
      await applyWalletChain(raw, { restore: true })
    } catch {
      // Stays disconnected: Connect wallet is one click away.
    } finally {
      restoring = false
      force()
    }
  }

  /** Disconnects for good: forgets the wallet and the keys this browser saved for it. */
  async function disconnectWallet(): Promise<void> {
    const owner = session.owner
    unbindWallet()
    writeLastWallet(undefined)
    if (owner !== undefined) forgetViewKeys(owner)
    restoring = false
    unlockDeclined = undefined
    session.wallet = undefined
    session.account = undefined
    session.readProvider = undefined
    session.owner = undefined
    clearVaultState()
    setStatusState((s) => ({ ...s, connect: undefined }))
    force()
    try {
      const { disconnect } = await import("@starknet-io/get-starknet")
      await disconnect({ clearLastWallet: true })
    } catch {
      // The wallet's own memory of the last connection is cleared on a best-effort basis.
    }
    toast.success("Wallet disconnected")
  }

  async function switchToMainnet(): Promise<void> {
    const wallet = session.wallet
    if (!wallet) {
      await connectWallet()
      return
    }
    setSwitching(true)
    try {
      const target = hexChainId("SN_MAIN") as constants.StarknetChainId
      if (session.account) {
        await session.account.switchStarknetChain(target)
      } else {
        await wallet.request({
          type: "wallet_switchStarknetChain",
          params: { chainId: target },
        })
      }
      const raw = await requestChainId(wallet, session.account)
      await applyWalletChain(raw)
    } catch (e) {
      toast.error("Couldn’t switch network", { description: errorText(e) })
    } finally {
      setSwitching(false)
    }
  }

  /**
   * What an owner action on vault `index` signs with: its owner key (from the connect signature,
   * never stored or sent) and the vault's current nonce, read fresh.
   */
  async function ownerAction(index: number, vault: bigint): Promise<VaultActionContext> {
    let signature = session.seed
    if (!signature) {
      // Only the viewing keys are saved in this browser: a change to an agent asks for the
      // signature now (free, sends nothing) and checks it opens this very agent.
      const owner = session.owner
      if (!session.account || owner === undefined) throw new Error("connect your wallet first")
      signature = await signVaultKeySeed(session.account, keysContext())
      if (session.owner !== owner) throw new Error("your wallet switched accounts. Nothing was changed.")
      const found = await reader().getVault(ownerKeysFromSeed(forVault(signature, index)).ownerPublicKey)
      if (found !== vault) throw new Error("this signature doesn’t open that agent. Use the wallet that created it.")
      rememberSeed(signature)
      openSelected()
      force()
    }
    const { ownerKey } = ownerKeysFromSeed(forVault(signature, index))
    const [nonce] = await rpc().callContract({
      contractAddress: `0x${vault.toString(16)}`,
      entrypoint: "get_owner_nonce",
      calldata: [],
    })
    return { chainId: settings.chainId, ownerPrivateKey: ownerKey, vault, nonce: BigInt(nonce) }
  }

  const keysContext = () => ({
    chainId: settings.chainId,
    registry: settings.registry,
    owner: session.owner!,
  })

  /** Asks the wallet to sign the vault-keys message. `confirm` signs twice (determinism check). */
  async function signSeed(
    confirm: boolean,
    key: StatusKey
  ): Promise<KeySeed | undefined> {
    if (!session.account || session.owner === undefined) return undefined
    setStatus(
      key,
      confirm
        ? "Sign the vault-keys message in your wallet (twice, to check your wallet signs it the same way each time)…"
        : "Sign the vault-keys message in your wallet…",
      "pending"
    )
    return await signVaultKeySeed(session.account, keysContext(), { confirm })
  }

  /**
   * The seed for the selected vault (`forVault(signature, its number)`): the signature cached in
   * this tab, or re-signed, and checked against the vault's on-chain viewing key either way.
   */
  async function vaultSeed(key: StatusKey): Promise<KeySeed | undefined> {
    const index = session.vaultIndex ?? 0
    const signature = session.seed ?? (await signSeed(false, key))
    if (!signature) return undefined
    const seed = forVault(signature, index)
    assertSeedMatchesVault(seed, session.info!.viewingPublicKey)
    rememberSeed(signature)
    session.viewingKey = viewingKeyFromSeed(seed)
    return seed
  }

  /**
   * Where the vault's agent keys stand: its AgentSet history from its creation block (found once
   * and cached), plus its current key read fresh.
   */
  async function agentIndices(seed: KeySeed) {
    const at = await agentKeyIndices(rpc(), session.vault!, seed, {
      fromBlock: session.vaultBlock,
    })
    if (at.fromBlock > 0) session.vaultBlock = at.fromBlock
    return at
  }

  /**
   * Right after connecting: the one signature every agent comes from. It finds them (each agent's
   * account is owned by a key derived from it, not by the wallet) and opens all of them without
   * asking again (owner keys, viewing keys, access keys, fee accounts, saved guardrails). Skipped
   * when the owner already declined it for this connection.
   */
  async function unlockAgents(again = false): Promise<void> {
    const owner = session.owner
    const account = session.account
    // Keys saved in this browser already open the agents for reading: no signature needed.
    if (session.seed || (!again && session.viewCache) || owner === undefined || !account || !settings.registry)
      return
    if (unlockDeclined === owner) return
    const id = "unlock"
    toast.loading("One signature to open your agents", {
      id,
      description: "Confirm in your wallet. It’s free and sends nothing.",
    })
    try {
      const signature = await signVaultKeySeed(account, keysContext())
      if (session.owner !== owner) return
      rememberSeed(signature)
      setLoading(true)
      try {
        await refresh()
      } finally {
        setLoading(false)
      }
      toast.dismiss(id)
    } catch {
      unlockDeclined = owner
      force()
      toast.message("Your agents stay hidden", {
        id,
        description: "Sign whenever you’re ready: use Open your agents.",
      })
    }
  }

  async function unlock(): Promise<void> {
    unlockDeclined = undefined
    await unlockAgents(true)
  }

  /**
   * The selected agent's keys, from the signature already given (no prompt): its viewing key,
   * and its current access key with its fee account. Nothing when that signature doesn't give
   * this vault's on-chain viewing key.
   */
  function openSelected(): void {
    const signature = session.seed
    const info = session.info
    if (!info) return
    if (!signature) {
      // No signature in this tab: the viewing key this browser saved, if it is still this agent's.
      const saved = session.viewCache?.vaults.find((v) => v.index === (session.vaultIndex ?? 0))
      if (saved && derivePublicKey(saved.viewingKey) === info.viewingPublicKey) {
        session.viewingKey = saved.viewingKey
      } else if (session.viewCache) {
        // Not this agent's key any more: forget the saved keys and ask for the signature again.
        if (session.owner !== undefined) forgetViewCache(session.owner)
        session.viewCache = undefined
      }
      return
    }
    const seed = forVault(signature, session.vaultIndex ?? 0)
    try {
      assertSeedMatchesVault(seed, info.viewingPublicKey)
    } catch {
      return
    }
    session.viewingKey = viewingKeyFromSeed(seed)
    if (info.agentPublicKey === 0n) session.agent = undefined
    else if (session.agent?.agentPublicKey !== info.agentPublicKey) {
      const index = findAgentKeyIndex(seed, info.agentPublicKey)
      session.agent = index === undefined ? undefined : agentKeysFromSeed(seed, index)
    }
  }

  /** The saved guardrails, decrypted with the viewing key, as the draft (unless it has unsaved edits). */
  async function showSavedGuardrails(): Promise<void> {
    const encrypted = session.encrypted
    const saved = session.version
    const vault = session.vault
    const info = session.info
    if (!encrypted || !saved || !session.viewingKey || !info) return
    if (session.guardrailsShown === saved || session.draftDirty) return
    try {
      const g = decryptGuardrails({ owner: info.owner, viewingKey: session.viewingKey, encrypted })
      const decimals = new Map<bigint, number>()
      for (const r of g.tokenRules) {
        const d = await decimalsOf(r.token)
        if (d === undefined) return
        decimals.set(r.token, d)
      }
      if (session.vault !== vault || session.draftDirty) return
      let contacts: Contact[] = []
      let profile = {}
      try {
        contacts = decryptContacts({
          viewingKey: session.viewingKey,
          encrypted,
          contacts: session.contacts ?? [],
          recipients: g.recipients,
        })
        profile = decryptProfile({ viewingKey: session.viewingKey, encrypted, contacts: session.contacts ?? [] })
      } catch {
        // Names that don't decrypt are left out; the guardrails stand without them.
      }
      session.draft = guardrailsToDraft(g, session.currentBlock, (t) => decimals.get(t)!, contacts, profile)
      session.draftSaved = true
      session.guardrailsShown = saved
    } catch {
      // Not readable with this key: the page keeps a fresh draft.
    }
  }

  /**
   * The agent's private balance: its unspent notes in the STRK20 pool, read with the viewing key
   * (no prompt). One read at a time; a result for an agent no longer shown is dropped.
   */
  async function readBalances(): Promise<void> {
    const vault = session.vault
    const viewingKey = session.viewingKey
    const pool = session.info?.pool
    if (vault === undefined || viewingKey === undefined || !pool || balancesReading === vault) return
    balancesReading = vault
    try {
      const { privateBalances } = await import("./fund")
      const rpcUrl = rpcUrlOf(rpc() as RpcProvider)
      if (!rpcUrl) throw new Error("no node address")
      const found = await privateBalances({ rpcUrl, pool, vault, viewingKey })
      const rows = await Promise.all(
        found.map(async (b) => ({ ...b, decimals: (await decimalsOf(b.token)) ?? 18 }))
      )
      if (session.vault !== vault) return
      // Most held first, in whole tokens (raw amounts differ by each token's decimals).
      const whole = (b: AgentBalance) => b.amount * 10n ** BigInt(Math.max(0, 36 - b.decimals))
      session.balances = rows.sort((a, b) => (whole(b) > whole(a) ? 1 : whole(b) < whole(a) ? -1 : 0))
      session.balancesFailed = false
    } catch {
      if (session.vault !== vault) return
      session.balancesFailed = true
    } finally {
      if (balancesReading === vault) balancesReading = undefined
      force()
    }
  }

  /**
   * The trading agent's standing: its record under the rules in force, at the kept marks, its last
   * trade booked at `fill` (what it really brought), as the agent's next transaction books it.
   */
  async function readTrading(
    r: TyphoonReader,
    vault: bigint,
    saved: TradingRules | undefined,
    record: Parameters<typeof tradingView>[0] | undefined,
    fill: bigint
  ): Promise<TradingSnapshot | undefined> {
    const [block, savedAt, oracle] = await Promise.all([
      rpc().getBlock("latest"),
      r.getGuardrailsSavedAt(vault),
      r.getPriceOracle(),
    ])
    const now = BigInt(block.timestamp)
    const rules = effectiveRules(record?.rules, saved, savedAt, now)
    if (!rules) return undefined
    const current = record ?? freshRecord(rules, now)
    const markets = new Map<bigint, { markX128: bigint; depthUsd: bigint; hasDepth: boolean }>()
    const markedAt: Record<string, bigint> = {}
    await Promise.all(
      current.positions.map(async (p) => {
        const m = await r.getMarket(p.token)
        if (m.markX128 === 0n) return
        markets.set(p.token, m)
        markedAt[`0x${p.token.toString(16)}`] = m.updatedAt
      })
    )
    const appliesAt = fullyAppliesAt(record?.rules, savedAt, now)
    return {
      view: tradingView(current, rules, now, markets, oracle.usdcDecimals, fill),
      ...(appliesAt !== undefined && saved ? { saved, appliesAt } : {}),
      fresh: !record,
      now,
      lastAt: current.lastAt,
      markedAt,
    }
  }

  /**
   * What the agent has used and what's left: the saved guardrails and its latest spend record,
   * decrypted with the viewing key, run through the derive's own rules (`computeLimits`), as the
   * agent's `limits` does. Read-only; nothing is asked of the wallet.
   */
  async function readLimits(): Promise<void> {
    const vault = session.vault
    const info = session.info
    const viewingKey = session.viewingKey
    const encrypted = session.encrypted
    if (vault === undefined || !info || viewingKey === undefined || !encrypted) {
      session.limits = undefined
      session.trading = undefined
      return
    }
    if (limitsReading === vault) return
    limitsReading = vault
    try {
      const r = reader()
      const identityKey = computeIdentityKey(vault, viewingKey, info.registry)
      let next = session.spendNext ?? 0n
      while (await r.isSlotWritten(stateSlotId(identityKey, next))) next++
      const { state, trading: record } =
        next === 0n
          ? { state: GENESIS_STATE, trading: undefined }
          : decryptAgentRecord(identityKey, next - 1n, await r.getStateSlot(stateSlotId(identityKey, next - 1n)))
      const policy = decryptGuardrails({ owner: info.owner, viewingKey, encrypted })
      // The record's last trade really brought what its settle wrote under the record's slot.
      const fill =
        record && record.pending.kind !== PENDING_NONE
          ? await r.getTradeFill(stateSlotId(identityKey, next - 1n))
          : 0n
      const trading =
        policy.trading || record ? await readTrading(r, vault, policy.trading, record, fill) : undefined
      if (session.vault === vault) session.trading = trading
      const block = session.currentBlock ?? BigInt(await rpc().getBlockNumber())
      const decimals: Record<string, number> = {}
      for (const rule of policy.tokenRules)
        decimals[`0x${rule.token.toString(16)}`] = (await decimalsOf(rule.token)) ?? 18
      if (session.vault !== vault) return
      session.limitDecimals = decimals
      session.spendNext = next
      session.limits = computeLimits(policy, state, {
        block,
        paused: info.paused,
        agentActive: info.agentPublicKey !== 0n,
        agentsPaused: session.registryState?.agentsPaused,
      })
    } catch {
      if (session.vault === vault) {
        session.limits = undefined
        session.trading = undefined
      }
    } finally {
      if (limitsReading === vault) limitsReading = undefined
      force()
    }
  }

  /**
   * The agent's transactions, newest first, read from the chain with the viewing key (no indexer,
   * no prompt). The first call reads the latest page and picks up new ones; `older` adds the page
   * before the oldest shown.
   */
  async function readHistory(older = false): Promise<void> {
    const vault = session.vault
    const info = session.info
    const viewingKey = session.viewingKey
    if (vault === undefined || !info || viewingKey === undefined || historyReading === vault) return
    historyReading = vault
    force()
    try {
      const r = reader()
      const identityKey = computeIdentityKey(vault, viewingKey, info.registry)
      let next = session.spendNext ?? 0n
      while (await r.isSlotWritten(stateSlotId(identityKey, next))) next++
      const shown = session.history ?? []
      const newest = shown.length ? BigInt(shown[0].n) : 0n
      const oldest = shown.length ? BigInt(shown[shown.length - 1].n - 1) : next
      const [from, to] = older
        ? [oldest > HISTORY_PAGE ? oldest - HISTORY_PAGE : 0n, oldest]
        : shown.length
          ? [newest, next]
          : [next > HISTORY_PAGE ? next - HISTORY_PAGE : 0n, next]
      const adapters = new Set(networkProtocols(settings.chainId, settings.registry).available.map((p) => p.adapter))
      // A bridge out (real-world payments fund the card wallet with one) shows as the bridge's.
      const bridgeOut = bridgeOutAdapter(settings.chainId)
      const bridge = bridgeOut !== undefined ? { feeToken: BigInt(STRK_TOKEN), adapter: bridgeOut } : undefined
      const rows =
        to > from
          ? await readAgentTxs({ provider: rpc(), reader: r, registry: info.registry, pool: info.pool, identityKey, adapters, bridge, from, to })
          : []
      for (const tx of rows) for (const o of tx.out) o.decimals = (await decimalsOf(o.token)) ?? 18
      if (session.vault !== vault) return
      session.spendNext = next
      session.history = older ? [...shown, ...rows] : [...rows, ...shown]
      session.historyFailed = false
    } catch {
      if (session.vault === vault) session.historyFailed = true
    } finally {
      if (historyReading === vault) historyReading = undefined
      force()
    }
  }

  function handoffFor(agent: AgentKeys | undefined): string {
    const index = session.vaultIndex ?? 0
    return handoffEnv(
      settings,
      session.vault,
      session.viewingKey,
      agent,
      { index, label: vaultName(index) },
      session.seed ? lasoSeedFromSeed(forVault(session.seed, index)) : undefined
    )
  }

  async function selectVault(index: number): Promise<void> {
    const entry = session.vaults?.find((v) => v.index === index)
    if (!entry) return
    session.creatingVault = false
    if (index !== session.vaultIndex) {
      writeStored("selected", index)
      session.vaultIndex = index
      clearSelectedVault()
      // Other pages' messages were about the vault shown before.
      setStatusState((s) => ({ connect: s.connect }))
      force()
    }
    await refresh()
  }

  /** Pauses or resumes the agent of any one of the owner's vaults, without switching to it. */
  async function setVaultPaused(index: number, paused: boolean): Promise<void> {
    const entry = session.vaults?.find((v) => v.index === index)
    if (!entry) return
    let action: VaultActionContext
    try {
      action = await ownerAction(index, entry.address)
    } catch (e) {
      setStatus("controls", errorText(e), "err")
      return
    }
    const ok = await send(
      paused ? ownerCalls.pause(action) : ownerCalls.unpause(action),
      "controls",
      paused ? "Pause" : "Resume",
      undefined,
      { agent: entry.label }
    )
    if (ok) await refresh()
  }

  /**
   * Before the first agent is made: the wallet signs the keys message once more, and it must match
   * the signature already given (keys that can't be re-derived would lose the agent).
   */
  async function confirmSeed(signature: KeySeed): Promise<void> {
    const again = await signVaultKeySeed(session.account!, keysContext())
    if (again.r !== signature.r || again.s !== signature.s) {
      // Never create from a signature the wallet doesn't give again. If it came from this
      // browser's storage, it is dropped: the next try asks the wallet afresh (and checks again).
      const owner = session.owner
      const saved = owner === undefined ? undefined : readSavedSeed(owner)
      if (owner !== undefined && saved && saved.r === signature.r && saved.s === signature.s) {
        forgetViewKeys(owner)
        session.seed = undefined
        session.viewCache = undefined
        throw new Error(SAVED_SEED_MISMATCH)
      }
      throw new TyphoonError("TY_NONDETERMINISTIC_SIGNATURE")
    }
  }

  /** The node's address, which the proof's pool reads go through. */
  function rpcUrlOf(provider: RpcProvider): string {
    return (
      settings.rpcUrl ||
      (provider as unknown as { channel?: { nodeUrl?: string } }).channel
        ?.nodeUrl ||
      ""
    )
  }

  /**
   * One click: the agent's keys (the owner's signature, unless this tab has it) and its vault with
   * its access key (sent by Typhoon's paymaster for a private agent, by the wallet for a linked
   * one). The owner does nothing more: the agent turns on its private payments itself the first
   * time it runs (the skill's `register`, vault.cairo `AgentCall::Register`); the app only shows
   * whether they are on (`session.poolPublicKey`).
   */
  async function createVault(label?: string, mode: AgentMode = "private", avatar?: AvatarCode): Promise<void> {
    if (!settings.registry || !session.account || session.owner === undefined)
      return
    if (creation?.state === "running") return
    const owner = session.owner
    setBusy((b) => ({ ...b, vault: true }))
    setStatusState((st) => ({ ...st, vault: undefined }))
    const initialIndex = session.vaults?.length ?? 0
    const clean = cleanAgentLabel(label ?? "")
    let tag: { index: number; agent: string; avatar: AvatarCode; vault?: bigint } = {
      index: initialIndex,
      agent: clean || defaultVaultLabel(initialIndex),
      avatar: avatar ?? defaultAvatar(initialIndex),
    }
    const step = (s: FundStep) => setCreation({ ...tag, state: "running", step: s })
    let created = false
    const fail = (e: unknown) => {
      const message = createErrorText(e, created)
      setCreation({ ...tag, state: "error", message, created })
      if (!created) setStatus("vault", message, "err")
    }
    step({ step: "preparing" })
    try {
      // The signature every agent comes from (asked once, at connect, unless declined).
      let seed = session.seed
      if (!seed) {
        step({ step: "wallet-keys" })
        seed = await signVaultKeySeed(session.account, keysContext())
        if (session.owner !== owner) return
        rememberSeed(seed)
      }
      const opened = seed
      // The next free number, read fresh: the first owner key with no vault yet (the registry
      // refuses a second vault under one key: TY_VAULT_EXISTS if another tab got there first).
      const index = (
        await reader().getVaultsOf((v) => ownerKeysFromSeed(forVault(opened, v)).ownerPublicKey)
      ).length
      const name = clean || defaultVaultLabel(index)
      tag = { index, agent: name, avatar: avatar ?? defaultAvatar(index) }
      const storedName = encodeProfile(name, tag.avatar)
      // The first agent's keys must come back from the wallet the same way every time: the
      // wallet signs once more and the two must match. Later agents were found with the same
      // signature, which already proves it.
      if (index === 0) {
        step({ step: "wallet-keys" })
        await confirmSeed(seed)
      }
      step({ step: "preparing" })
      const keys = vaultKeysFromSeed(forVault(seed, index), 0n)
      // Typhoon's fee for the new agent, from the wallet straight to the treasury, unless an
      // earlier try already paid it (it is kept per agent until the agent is created).
      const ownerPublicKey = ownerKeysFromSeed(forVault(seed, index)).ownerPublicKey
      const fee = await getAgentFee(rpc(), settings.registry)
      const feeCalls =
        fee.amount > 0n && !(await isCreationFeePaid(rpc(), settings.registry, ownerPublicKey))
          ? ownerCalls.payCreationFee({ registry: settings.registry, ownerPublicKey, fee })
          : []
      const feeText = `${formatUnits(fee.amount, 18)} STRK`
      if (feeCalls.length > 0) {
        const held = await tokenBalance(rpc(), fee.token, BigInt(owner))
        if (held < fee.amount)
          throw new FundError(
            `Creating an agent costs ${feeText}, paid from your wallet, which has ${formatUnits(held, 18)} STRK. Add STRK to your wallet, then try again. Nothing was created.`
          )
      }
      const create = ownerCalls.createVault({
        chainId: settings.chainId,
        ownerPrivateKey: keys.ownerKey,
        registry: settings.registry,
        viewingPublicKey: keys.viewingPublicKey,
        agentPublicKey: keys.agentPublicKey,
        name: storedName,
        ownerAddress: mode === "linked" ? owner : undefined,
      })
      let sendError: unknown
      // A linked agent: the wallet pays the fee and creates it in one transaction. A private one:
      // the wallet pays the fee, then Typhoon's paymaster creates it (the wallet sends nothing
      // that names the agent).
      const viaPaymaster = paymasterUrl() !== "" && mode === "private"
      const calls = viaPaymaster ? [create] : [...feeCalls, create]
      if (viaPaymaster && feeCalls.length > 0) {
        step({ step: "wallet-fee", amount: feeText })
        const paid = await send(feeCalls, "vault", "Pay the agent fee", undefined, {
          agent: name,
          quiet: true,
          onSent: () => step({ step: "sending" }),
          onError: (e) => (sendError = e),
        })
        if (!paid) return fail(sendError)
      }
      step({ step: viaPaymaster ? "sending" : "wallet-send" })
      const ok = await send(
        calls,
        "vault",
        index === 0 ? "Create agent" : "Create another agent",
        undefined,
        {
          agent: name,
          quiet: true,
          onSent: () => step({ step: "sending" }),
          onError: (e) => (sendError = e),
        }
      )
      if (!ok) return fail(sendError)
      created = true
      rememberSeed(seed)
      cacheProfile(index, storedName)
      writeStored("selected", index)
      session.vaultIndex = index
      clearSelectedVault()
      await refresh()
      const vault = session.vaults?.find((v) => v.index === index)?.address
      tag = { ...tag, vault }
      if (session.vaultIndex === index) {
        session.viewingKey = keys.viewingKey
        session.agent = keys
        session.handoff = handoffFor(keys)
      }
      force()
      setCreation({ ...tag, state: "done" })
      toast.success(`${name} is created`, {
        description: `${name} turns on private payments by itself the first time it runs.`,
      })
    } catch (e) {
      // For whoever debugs it: the real error, which the owner sees in plain words.
      console.error("Creating the agent failed:", e)
      if (created)
        log({
          label: "Setup not finished",
          kind: "err",
          detail: createErrorText(e, true),
          agent: tag.agent,
        })
      fail(e)
      if (created) await refresh()
    } finally {
      setBusy((b) => ({ ...b, vault: false }))
    }
  }

  async function recoverKeys(): Promise<void> {
    if (!session.vault || !session.info) return
    setBusy((b) => ({ ...b, keys: true }))
    try {
      const seed = await vaultSeed("keys")
      if (!seed) return
      const current = session.info.agentPublicKey
      const index = findAgentKeyIndex(seed, current)
      session.agent =
        index === undefined ? undefined : agentKeysFromSeed(seed, index)
      session.handoff = handoffFor(session.agent)
      await refresh()
      const text =
        current === 0n
          ? "Setup file ready, at the top of this page. This agent has no access key yet: use Create key under Agent controls."
          : index === undefined
            ? "Setup file ready, at the top of this page. This agent’s key can’t be recovered from your wallet: use Replace key under Agent controls."
            : `Setup file downloaded. Tell ${vaultName(session.vaultIndex ?? 0)} it’s downloaded: it picks the file up by itself.`
      // A usable file goes straight to the browser's downloads, named as the skill's `connect`
      // looks for it (typhoon-setup-<name>.env), so the human only tells the agent it's there.
      if (current !== 0n && index !== undefined && session.handoff) {
        download(setupFileName(vaultName(session.vaultIndex ?? 0)), session.handoff)
      }
      setStatus("keys", text, "ok")
      force()
      log({ label: "Setup file regenerated", kind: "info" })
      force()
    } catch (e) {
      setStatus("keys", `Could not get the setup file: ${errorText(e)}`, "err")
      toast.error("Could not get the setup file", {
        description: errorText(e),
      })
    } finally {
      setBusy((b) => ({ ...b, keys: false }))
    }
  }

  /** Signs now when the signature was skipped at connect: every agent's details open from it. */
  async function loadAgent(): Promise<void> {
    if (!session.vault || !session.info) return
    setBusy((b) => ({ ...b, details: true }))
    try {
      const seed = await vaultSeed("details")
      if (!seed) return
      await refresh()
      setStatusState((s) => ({ ...s, details: undefined }))
    } catch (e) {
      setStatus("details", `Couldn’t load the agent’s details: ${errorText(e)}`, "err")
      toast.error("Couldn’t load the agent’s details", {
        description: errorText(e),
      })
    } finally {
      setBusy((b) => ({ ...b, details: false }))
    }
  }

  const lookupKey = (address: string): string | undefined => {
    try {
      return `${settings.chainId}:${BigInt(address.trim()).toString(16)}`
    } catch {
      return undefined
    }
  }

  /** Reads the token's decimals (and, if it has one, its symbol) from its contract. */
  async function readToken(address: bigint): Promise<TokenLookup> {
    const call = (entrypoint: string) =>
      rpc().callContract({
        contractAddress: `0x${address.toString(16)}`,
        entrypoint,
        calldata: [],
      })
    try {
      const decimals = parseDecimals(await call("decimals"))
      if (decimals === undefined) return { state: "error" }
      let symbol: string | undefined
      try {
        symbol = decodeCairoString(await call("symbol"))
      } catch {
        // No readable symbol: the decimals are all that is needed.
      }
      return { state: "ok", decimals, symbol }
    } catch {
      return { state: "error" }
    }
  }

  function lookupToken(address: string): void {
    const key = lookupKey(address)
    if (
      !key ||
      findKnownToken(settings.chainId, settings.registry, address)?.decimals !==
        undefined
    )
      return
    if (tokenLookups.has(key)) return
    tokenLookups.set(key, { state: "loading" })
    force()
    void readToken(BigInt(address.trim())).then((r) => {
      tokenLookups.set(key, r)
      force()
    })
  }

  function isPriced(address: bigint): boolean | undefined {
    if (!settings.registry) return undefined
    const key = `${settings.registry}:${address.toString(16)}`
    const known = priceFeeds.get(key)
    if (known === "loading") return undefined
    if (known !== undefined) return known
    priceFeeds.set(key, "loading")
    const registry = settings.registry
    // Priced: the registry's USDC itself (one for one), or a token with a price feed (Ekubo's
    // average, or a vault share's through its asset).
    void Promise.all([
      rpc().callContract({ contractAddress: registry, entrypoint: "get_price_oracle", calldata: [] }),
      rpc().callContract({
        contractAddress: registry,
        entrypoint: "get_price_feed",
        calldata: [`0x${address.toString(16)}`],
      }),
    ])
      .then(
        ([oracle, feed]) => {
          const hasOracle = BigInt(oracle[0] ?? "0") !== 0n
          const isUsdc = BigInt(oracle[1] ?? "0") === address
          const hasFeed = BigInt(feed[0] ?? "0") !== 0n || BigInt(feed[1] ?? "0") !== 0n
          priceFeeds.set(key, hasOracle && (isUsdc || hasFeed))
        },
        () => priceFeeds.delete(key)
      )
      .finally(force)
    return undefined
  }

  function tokenLookup(address: string): TokenLookup | undefined {
    const key = lookupKey(address)
    return key ? tokenLookups.get(key) : undefined
  }

  function tokenName(address: string): string {
    const known = findKnownToken(settings.chainId, settings.registry, address)
    if (known) return known.symbol
    const l = tokenLookup(address)
    return l?.state === "ok" && l.symbol ? l.symbol : "this token"
  }

  /** The token's decimals: from the list when it carries them, else read from the token itself. */
  async function decimalsOf(address: bigint): Promise<number | undefined> {
    const hexAddress = `0x${address.toString(16)}`
    const known = findKnownToken(
      settings.chainId,
      settings.registry,
      hexAddress
    )?.decimals
    if (known !== undefined) return known
    const key = lookupKey(hexAddress)!
    let l = tokenLookups.get(key)
    if (!l || l.state !== "ok") {
      l = await readToken(address)
      tokenLookups.set(key, l)
      force()
    }
    return l.state === "ok" ? l.decimals : undefined
  }

  async function walletBalance(token: bigint): Promise<string | undefined> {
    if (session.owner === undefined) return undefined
    try {
      const r = await rpc().callContract({
        contractAddress: `0x${token.toString(16)}`,
        entrypoint: "balance_of",
        calldata: [`0x${session.owner.toString(16)}`],
      })
      const raw = BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n)
      const decimals = await decimalsOf(token)
      return decimals === undefined ? undefined : formatUnits(raw, decimals)
    } catch {
      return undefined
    }
  }

  /** The record of a deposit that waits to be sent to an agent (./held-deposit.ts). */
  const heldFor = (vault: bigint, token: bigint) =>
    session.owner === undefined
      ? undefined
      : heldDeposits(() => localStorage, {
          chain: normalizeChainId(settings.chainId),
          owner: session.owner,
          vault,
          token,
        })

  async function fundAgent(token: bigint, amountText: string, publicly = false): Promise<void> {
    const vault = session.vault
    const info = session.info
    if (funding?.state === "running" || !session.account || vault === undefined || !info || !settings.pool)
      return
    const symbol = tokenName(`0x${token.toString(16)}`)
    const tag = { vault, agent: vaultName(session.vaultIndex ?? 0) }
    const fail = (message: string, canGoPublic = false) => {
      setFunding({ ...tag, state: "error", message, canGoPublic })
      setStatus("fund", message, "err")
    }
    const onStep = (step: FundStep) => setFunding({ ...tag, state: "running", step, publicly })
    setBusy((b) => ({ ...b, fund: true }))
    onStep({ step: "preparing" })
    try {
      if (info.agentPublicKey === 0n)
        return fail(
          `Set up ${vaultName(session.vaultIndex ?? 0)} first, on the Agents page.`
        )
      const decimals = await decimalsOf(token)
      if (decimals === undefined)
        return fail(
          `We couldn’t read ${symbol}’s details. Try again in a moment.`
        )
      let amount: bigint
      try {
        amount = parseUnits(amountText.trim(), decimals)
      } catch {
        return fail(`Enter an amount as a number, like 12.5.`)
      }
      if (amount <= 0n) return fail("Enter an amount above 0.")
      const pool = BigInt(settings.pool)
      const owner = session.owner
      const wallet = session.wallet
      const chain = settings.chainId
      const held = heldFor(vault, token)
      if (!wallet || owner === undefined || !held || info.pool !== pool || !session.poolPublicKey ||
          session.poolPublicKey !== info.viewingPublicKey)
        return fail("Verify this agent’s STRK20 registration first.")
      const provider = rpc()
      const rpcUrl = rpcUrlOf(provider)
      const viewingKey = session.viewingKey
      const { channelOpen, depositPublicly, depositToAgent } = await import("./fund")
      const [currentOwner, currentChain] = await Promise.all([
        ownerFromWallet(wallet, undefined, true),
        requestChainId(wallet),
      ])
      if (currentOwner !== owner || normalizeChainId(currentChain) !== normalizeChainId(chain))
        return fail("Reconnect the selected wallet on the correct network.")
      if (publicly) {
        const account = session.account
        const seed = await vaultSeed("fund")
        if (!seed || viewingKey === undefined) return fail("Nothing was sent: the signature was cancelled.")
        if (session.vault !== vault || session.owner !== owner || settings.chainId !== chain)
          return fail("Nothing was sent: the selected agent or wallet changed.")
        const hash = await depositPublicly({
          provider, rpcUrl, chainId: chain, pool, registry: BigInt(settings.registry), vault, viewingKey,
          wallet: { address: account.address, execute: (calls) => account.execute(calls) },
          ownerPrivateKey: ownerKeysFromSeed(seed).ownerKey,
          proverUrl: proverUrl(), paymasterUrl: paymasterUrl(), registered: true, token, amount, onStep,
        })
        const added = formatUnits(amount, decimals)
        log({ label: `Added ${added} ${symbol}`, kind: "ok", hash, agent: tag.agent })
        setFunding({ ...tag, state: "done", amount: added, symbol })
        setStatus("fund", `Added ${added} ${symbol}.`, "ok")
        toast.success(`${added} ${symbol} added`)
        await refresh()
        return
      }
      const done = await depositToAgent({
        provider, wallet, pool, vault, token, decimals, amount, held,
        viewingPublicKey: info.viewingPublicKey,
        channelOpen: async () =>
          viewingKey !== undefined && rpcUrl !== "" && channelOpen({ rpcUrl, pool, vault, viewingKey, sender: owner }),
        stillSelected: () => session.wallet === wallet && session.owner === owner &&
          session.vault === vault && settings.chainId === chain && BigInt(settings.pool) === pool &&
          session.poolPublicKey === info.viewingPublicKey && session.info?.viewingPublicKey === info.viewingPublicKey,
        onStep,
      })
      const moved = `${formatUnits(done.sent || done.deposited, decimals)} ${symbol}`
      if (done.sent === 0n) {
        // The first time: it waits in the wallet's private balance, and the page offers to send it.
        log({ label: `Deposited ${moved} into your private balance`, kind: "ok", hash: done.hash, agent: tag.agent })
        setFunding(undefined)
        setStatus("fund", `Deposited ${moved}. Send it to ${tag.agent} next.`, "ok")
        toast.success(`${moved} deposited. Send it to ${tag.agent} next.`)
        return
      }
      log({ label: `Added ${moved}`, kind: "ok", hash: done.hash, agent: tag.agent })
      setFunding({ ...tag, state: "done", amount: formatUnits(done.sent, decimals), symbol })
      setStatus("fund", `Added ${moved}.`, "ok")
      toast.success(`${moved} added`)
      await refresh()
    } catch (e) {
      const canGoPublic = !publicly && walletRefusal(e) === "unsupported" && !heldFor(vault, token)?.read()
      fail(canGoPublic ? "This wallet can’t deposit privately." : fundErrorText(e), canGoPublic)
    } finally {
      setBusy((b) => ({ ...b, fund: false }))
    }
  }

  async function saveAgentProfile(index: number, label: string, avatar: AvatarCode): Promise<boolean> {
    const entry = session.vaults?.find((v) => v.index === index)
    const scope = vaultStoreKey("names")
    if (!entry || !scope) return false
    const clean = cleanAgentLabel(label) || defaultVaultLabel(index)
    if (clean === entry.label && avatar === entry.avatar) return true
    const stored = encodeProfile(clean, avatar)
    try {
      const owner = await ownerAction(index, entry.address)
      if (scope !== vaultStoreKey("names")) return false
      const saved = await send(ownerCalls.setName({ ...owner, name: stored }), "controls", "Update agent", undefined, {
        agent: entry.label,
      })
      // Keep the confirmed profile on screen and in the cache until the chain accepts the change.
      if (!saved || scope !== vaultStoreKey("names")) return false
      cacheProfile(index, stored)
      const current = session.vaults?.find((v) => v.address === entry.address)
      if (current) {
        current.label = clean
        current.avatar = avatar
      }
      force()
      return true
    } catch (e) {
      setStatus("controls", errorText(e), "err")
      return false
    }
  }

  async function saveGuardrails(): Promise<void> {
    if (!settings.registry) return
    const owner = session.owner
    const vault = session.vault
    if (owner === undefined || vault === undefined) return
    try {
      const decimals = new Map<bigint, number | undefined>()
      for (const r of session.draft.rules) {
        try {
          const token = BigInt(r.token.trim())
          if (!decimals.has(token)) decimals.set(token, await decimalsOf(token))
        } catch {
          // Not an address: draftToGuardrails says so in plain words.
        }
      }
      const index = session.vaultIndex ?? 0
      const tokens = {
        decimalsOf: (token: bigint) => decimals.get(token),
        nameOf: (token: bigint) => tokenName(`0x${token.toString(16)}`),
      }
      // Checked before asking for a signature (the services' wallets come after it).
      if (!(session.draft.services ?? []).length) draftToGuardrails(session.draft, session.currentBlock, tokens)
      // Committed to the vault's owner key, and signed with it at the version it replaces.
      const { ownerPrivateKey } = await ownerAction(index, vault)
      const seed = session.seed
      const guardrails = draftToGuardrails(
        session.draft,
        session.currentBlock,
        tokens,
        seed ? { walletOf: (kind) => serviceWalletOf(seed, index, kind) } : undefined
      )
      const encrypted = encryptGuardrails({
        owner: session.info!.owner,
        vaultViewingPublicKey: session.info!.viewingPublicKey,
        guardrails,
        // The names of the wallets on the list, saved (encrypted) with the guardrails.
        contacts: draftToContacts(session.draft),
        // Where purchases are delivered and receipts go: read-only for the agent.
        profile: draftToProfile(session.draft),
      })
      const registry = BigInt(settings.registry)
      const version = await reader().getGuardrailsVersion(vault)
      if (
        await send(
          ownerCalls.setGuardrails({
            chainId: settings.chainId,
            ownerPrivateKey,
            registry,
            vault,
            encrypted,
            version,
          }),
          "guardrails",
          "Save guardrails",
          (events) =>
            savedGuardrailsFor(events, registry, vault)
              ? undefined
              : "the vault’s guardrails did not change. Nothing changed for this agent."
        )
      ) {
        const name = vaultName(session.vaultIndex ?? 0)
        if (session.vault === vault) {
          session.draftDirty = false
          session.draftSaved = true
        }
        await refresh()
        setStatus(
          "guardrails",
          `Guardrails saved. ${name} must follow them from its next payment. A payment it had already started can still finish under the old ones for a few minutes.`,
          "ok"
        )
      }
    } catch (e) {
      setStatus("guardrails", errorText(e), "err")
      toast.error("Could not save guardrails", { description: errorText(e) })
    }
  }

  /** The connect signature, asked for once when this tab has none, checked against the owner's agents. */
  async function connectSeed(key: StatusKey): Promise<KeySeed | undefined> {
    if (session.seed) return session.seed
    const owner = session.owner
    if (!session.account || owner === undefined) throw new Error("connect your wallet first")
    const signature = await signVaultKeySeed(session.account, keysContext())
    if (session.owner !== owner) throw new Error("your wallet switched accounts. Nothing was changed.")
    const first = session.vaults?.[0]
    if (first) {
      const found = await reader().getVault(ownerKeysFromSeed(forVault(signature, first.index)).ownerPublicKey)
      if (found !== first.address) throw new Error("this signature doesn’t open your agents. Use the wallet that created them.")
    }
    rememberSeed(signature)
    setStatusState((s) => ({ ...s, [key]: undefined }))
    force()
    return signature
  }

  /** The owner's agent at `vault`, with its keys from the connect signature. */
  async function agentByVault(vault: bigint, key: StatusKey) {
    const entry = session.vaults?.find((v) => v.address === vault)
    if (!entry) throw new Error("this approval is for an agent this wallet doesn’t own. Connect the wallet that created it.")
    const seed = await connectSeed(key)
    if (!seed) throw new Error("the signature is needed to approve")
    const keys = forVault(seed, entry.index)
    return { entry, seed, viewingKey: viewingKeyFromSeed(keys), ownerKey: ownerKeysFromSeed(keys).ownerKey }
  }

  async function readPurchaseApprovals(vault: bigint, kind: number): Promise<FoundApproval[] | undefined> {
    const entry = session.vaults?.find((v) => v.address === vault)
    if (!entry || !session.seed || !settings.registry) return undefined
    const keys = forVault(session.seed, entry.index)
    const wallet = BigInt(serviceWalletOf(session.seed, entry.index, kind))
    return (await readApprovals(reader(), viewingKeyFromSeed(keys), wallet)).approvals
  }

  /** How long an approval counts: the agent buys right after it, so a short time is enough. */
  const APPROVAL_SECONDS = 60n * 60n

  async function approvePurchase(request: ApprovalRequest): Promise<boolean> {
    if (!settings.registry) return false
    const intent = request.intent
    try {
      const service = serviceByKind(intent.kind)
      if (!service) throw new Error("this approval is for a service Typhoon doesn’t know. Update the agent’s skill.")
      const { entry, seed, viewingKey, ownerKey } = await agentByVault(request.vault, "approve")
      const wallet = BigInt(serviceWalletOf(seed, entry.index, intent.kind))
      const found = await readApprovals(reader(), viewingKey, wallet)
      const hash = intentHash(intent)
      const now = BigInt(Math.floor(Date.now() / 1000))
      const already = found.approvals.find((a) => a.intentHash === hash && !a.used && a.expiresAt >= now)
      if (already) {
        setStatus("approve", `Already approved. ${entry.label} can buy it until ${new Date(Number(already.expiresAt) * 1000).toLocaleTimeString()}.`, "ok")
        return true
      }
      if (found.free === undefined)
        throw new Error(`${entry.label} has too many approvals it hasn’t used yet for ${service.name}. Let it finish those purchases first.`)
      const registry = BigInt(settings.registry)
      const call = ownerCalls.approvePurchase({
        chainId: settings.chainId,
        ownerPrivateKey: ownerKey,
        registry,
        viewingKey,
        wallet,
        n: found.free,
        maxUsdc: intent.maxUsdc,
        expiresAt: now + APPROVAL_SECONDS,
        intentHash: hash,
      })
      const ok = await send(call, "approve", "Approve purchase", undefined, { agent: entry.label })
      if (ok) setStatus("approve", `Approved. ${entry.label} can buy it within the next hour, once.`, "ok")
      return ok
    } catch (e) {
      setStatus("approve", errorText(e), "err")
      return false
    }
  }

  async function changeTrading(change: "ask" | "restart"): Promise<boolean> {
    if (!session.draftSaved || session.draftDirty || !session.draft.trading) {
      setStatus(
        "trading",
        session.draftDirty
          ? "You have unsaved changes on the Guardrails page. Save or undo them first."
          : "Show the saved rules first (one signature), then try again.",
        "err"
      )
      return false
    }
    const before = JSON.parse(JSON.stringify(session.draft)) as Draft
    const tr = session.draft.trading
    if (change === "ask") tr.mode = "ask"
    else tr.restart = (BigInt(tr.restart || "0") + 1n).toString()
    session.draftDirty = true
    session.draftSaved = false
    force()
    await saveGuardrails()
    if (!session.draftSaved) {
      // Not saved: the draft goes back to the saved rules.
      session.draft = before
      session.draftDirty = false
      session.draftSaved = true
      // Why it wasn't saved is in the save's own status (shown on the Trading page too).
      force()
      return false
    }
    setStatus(
      "trading",
      change === "ask"
        ? "Done. Every buy now needs your OK."
        : "Restart saved. It applies once your wait for looser changes has passed.",
      "ok"
    )
    await readLimits()
    return true
  }

  /** How long a buy approval counts: the agent buys right after it, and prices move. */
  const TRADE_APPROVAL_SECONDS = 30n * 60n

  async function approveTrade(request: TradeApprovalRequest): Promise<boolean> {
    if (!settings.registry) return false
    try {
      const { entry, viewingKey, ownerKey } = await agentByVault(request.vault, "approve")
      const wallet = TRADE_APPROVAL_WALLET
      const found = await readApprovals(reader(), viewingKey, wallet)
      const hash = tradeIntentHash(request.token)
      const now = BigInt(Math.floor(Date.now() / 1000))
      const already = found.approvals.find(
        (a) => a.intentHash === hash && !a.used && a.expiresAt >= now && a.maxUsdc >= request.maxUsdc
      )
      if (already) {
        setStatus("approve", `Already approved. ${entry.label} can buy until ${new Date(Number(already.expiresAt) * 1000).toLocaleTimeString()}.`, "ok")
        return true
      }
      if (found.free === undefined)
        throw new Error(`${entry.label} has too many buy approvals it hasn’t used yet. Wait until they expire (30 minutes), then approve again.`)
      const call = ownerCalls.approvePurchase({
        chainId: settings.chainId,
        ownerPrivateKey: ownerKey,
        registry: BigInt(settings.registry),
        viewingKey,
        wallet,
        n: found.free,
        maxUsdc: request.maxUsdc,
        expiresAt: now + TRADE_APPROVAL_SECONDS,
        intentHash: hash,
      })
      const ok = await send(call, "approve", "Approve buy", undefined, { agent: entry.label })
      if (ok) setStatus("approve", `Approved. ${entry.label} can make this buy within the next 30 minutes, once.`, "ok")
      return ok
    } catch (e) {
      setStatus("approve", errorText(e), "err")
      return false
    }
  }

  async function agentControl(action: AgentAction): Promise<void> {
    const vault = session.vault!
    const index = session.vaultIndex ?? 0
    let owner: VaultActionContext
    try {
      owner = await ownerAction(index, vault)
    } catch (e) {
      setStatus("controls", errorText(e), "err")
      return
    }
    if (action === "pause")
      await send(ownerCalls.pause(owner), "controls", "Pause")
    if (action === "unpause")
      await send(ownerCalls.unpause(owner), "controls", "Resume")
    if (
      action === "remove-agent" &&
      (await send(ownerCalls.setAgent({ ...owner, agentPublicKey: 0n }), "controls", "Remove access key"))
    )
      session.agent = undefined
    if (action === "rotate-agent") {
      let next: AgentKeys
      try {
        const seed = await vaultSeed("controls")
        if (!seed) return
        // Never re-enable a revoked key: go past every key the vault ever accepted.
        const { next: index } = await agentIndices(seed)
        next = agentKeysFromSeed(seed, index)
      } catch (e) {
        setStatus(
          "controls",
          `Couldn’t create the new access key: ${errorText(e)}`,
          "err"
        )
        toast.error("Could not derive the new agent key", {
          description: errorText(e),
        })
        return
      }
      if (
        await send(
          ownerCalls.setAgent({ ...owner, agentPublicKey: next.agentPublicKey }),
          "controls",
          "Replace access key"
        )
      ) {
        session.agent = next
        session.handoff = handoffFor(next)
      }
    }
    await refresh()
  }

  React.useEffect(() => {
    void restoreWallet()
    // Once per page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const value: TyphoonState = {
    settings,
    serviceWallet: (kind: number) =>
      session.seed ? serviceWalletOf(session.seed, session.vaultIndex ?? 0, kind) : undefined,
    approvePurchase,
    approveTrade,
    changeTrading,
    refreshTrading: readLimits,
    readPurchaseApprovals,
    openServiceWallets: async () => {
      if (session.seed || !session.vault || !session.info) return
      setBusy((b) => ({ ...b, guardrails: true }))
      try {
        await vaultSeed("guardrails")
        setStatusState((s) => ({ ...s, guardrails: undefined }))
        force()
      } catch (e) {
        setStatus("guardrails", `Couldn’t open the service wallets: ${errorText(e)}`, "err")
      } finally {
        setBusy((b) => ({ ...b, guardrails: false }))
      }
    },
    session,
    connected: session.owner !== undefined,
    unsupportedNetwork: session.owner !== undefined && !settings.registry,
    loading,
    locked:
      session.owner !== undefined &&
      !!settings.registry &&
      session.seed === undefined &&
      session.viewCache === undefined,
    unlock,
    restoring,
    disconnectWallet,
    switching,
    status,
    activity,
    busy,
    lookupToken,
    tokenLookup,
    tokenName,
    isPriced,
    updateDraft: (fn, opts) => {
      fn(session.draft)
      if (!opts?.seed) {
        session.draftDirty = true
        session.draftSaved = false
      }
      force()
    },
    connectWallet,
    switchToMainnet,
    refresh,
    createVault,
    creation,
    clearCreation: () => setCreation(undefined),
    selectVault,
    setVaultPaused,
    setCreatingVault: (on) => {
      session.creatingVault = on
      // Adding another agent starts from a fresh form (a running creation keeps going).
      if (on) setCreation((c) => (c?.state === "running" ? c : undefined))
      force()
    },
    saveAgentProfile,
    vaultLabel: vaultName(session.vaultIndex ?? 0),
    recoverKeys,
    loadAgent,
    readHistory,
    historyReading: historyReading !== undefined && historyReading === session.vault,
    saveGuardrails,
    funding,
    fundAgent,
    heldDeposit: (token) =>
      session.vault === undefined ? undefined : waitingAmount(heldFor(session.vault, token)?.read()),
    keepDeposit: (token) => {
      if (session.vault !== undefined) heldFor(session.vault, token)?.write(undefined)
      force()
    },
    clearFunding: () => setFunding(undefined),
    walletBalance,
    canFund: !!session.wallet,
    agentControl,
    hideHandoff: () => {
      session.handoff = undefined
      force()
    },
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useTyphoon(): TyphoonState {
  const ctx = React.useContext(Ctx)
  if (!ctx) throw new Error("useTyphoon must be used inside <TyphoonProvider>")
  return ctx
}
