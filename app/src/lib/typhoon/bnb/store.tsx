// The app's store on BNB Chain testnet: the same `TyphoonState` the Starknet store gives the pages
// (store.tsx), read from and written to Typhoon's BNB contracts (EVM-next/contracts). The pages are
// the same on both networks; what BNB can't do yet (apps, real-world purchases) the pages show as
// "Coming soon" (`isBnb`). A private agent is owned by a key derived from
// the connect signature (`ownerWalletOf`): it signs every change and the paymaster sends it, so the
// owner's wallet never appears on-chain.
import * as React from "react"
import {
  BrowserProvider,
  Contract,
  Interface,
  JsonRpcProvider,
  ZeroAddress,
  type Wallet,
  getAddress,
  type Eip1193Provider,
  type JsonRpcSigner,
  formatUnits,
  parseUnits,
} from "ethers"
import { toast } from "sonner"

import { type AvatarCode, decodeProfile, defaultAvatar, encodeProfile } from "@/lib/agent-profile"
import { BNB_TESTNET } from "@/lib/network-choice"
import { decodeGuardrails, decodeSpendState, encodeGuardrails, type Guardrails } from "../core/guardrails.ts"
import {
  type MarketView,
  type TradeApprovalRequest,
  type TradingRecord,
  type TradingRules,
  PENDING_NONE,
  PENDING_SELL,
  effectiveRules,
  freshRecord,
  fullyAppliesAt,
  tradingView,
} from "../core/trading.ts"
import { computeLimits } from "../core/limits.ts"
import type { Contact } from "../core/contacts.ts"
import type { KeySeed } from "../core/keys.ts"
import { BLOCKS_PER_DAY, type Draft, defaultDraft, draftToContacts, draftToGuardrails, guardrailsToDraft } from "../guardrails"
import { download, setupFileName } from "../format"
import { type AgentTx, spentBetween } from "../history"
import { heldDeposits, waitingAmount } from "../held-deposit"
import { BNB_TOKENS, findKnownToken } from "../networks"
import {
  type ActivityEntry,
  type AgentAction,
  type CreateProgress,
  type FundProgress,
  type Session,
  type Status,
  type StatusKey,
  type TokenLookup,
  type TradingSnapshot,
  type TyphoonState,
  type VaultEntry,
  TyphoonContext,
  defaultVaultLabel,
} from "../store"
import {
  AGENT_TYPES,
  APPROVAL_SECONDS,
  APPROVE_TRADE_TYPES,
  type AgentRecord,
  CREATE_TYPES,
  MARKETS,
  MARKETS_ABI,
  MULTICALL_ABI,
  NAME_TYPES,
  PAUSE_TYPES,
  type OwnerRelay,
  discoverVaults,
  linkedSeed,
  ownerWalletOf,
  privateSeed,
  relayOwner,
  vaultDomain,
  DOMAIN,
  POLICY_TYPES,
  POOL,
  POOL_ABI,
  REGISTRY,
  REGISTRY_ABI,
  RPC_URL,
  TOKEN_ABI,
  TYPHOON_PROGRAM,
  USDC,
  VAULT_ABI,
  WBNB,
  agentWalletOf,
  identityKeyOf,
  keysTypedData,
  openContacts,
  openName,
  openPolicy,
  openRecord,
  paymentCount,
  readApprovals,
  sealContacts,
  sealName,
  sealPolicy,
  sealTradeApproval,
  rsOf,
  seedFromRS,
  seedOf,
  setupFile,
  slotOf,
  viewingCommitment,
  viewingKeyOf,
} from "./chain"
import { PoolReader, httpRpc, publicViewingKey, spendableBalance } from "./veil/index.js"
import { BnbFundError, GAS_RESERVE, fundFromWallet, openProverWindow } from "./fund"
import { readSeed, seedStorageKey, writeSeed } from "../saved-seed"

// The connect signature is kept in this browser per wallet, chain and registry, exactly as on
// Starknet (saved-seed.ts): a reload re-derives every key without signing again.
function savedSeed(wallet: string): KeySeed | undefined {
  try {
    return readSeed(localStorage, BNB_TESTNET, REGISTRY, BigInt(wallet))
  } catch {
    return undefined
  }
}
function saveSeed(wallet: string, seed: KeySeed): void {
  try {
    writeSeed(localStorage, BNB_TESTNET, REGISTRY, BigInt(wallet), seed)
  } catch {
    // Blocked storage: the signature is asked again after a reload.
  }
}
function forgetSeed(wallet: string): void {
  try {
    localStorage.removeItem(seedStorageKey(BNB_TESTNET, BigInt(wallet)))
  } catch {
    // Ignore.
  }
}
/** Opens the agents from the signature saved for this wallet; false when there is none. */
function openSavedSeed(wallet: string): boolean {
  const saved = savedSeed(wallet)
  if (!saved) return false
  extra.seedHex = seedFromRS(saved)
  session.seed = saved
  return true
}

type Provider = Eip1193Provider & {
  on?: (event: string, handler: (...args: unknown[]) => void) => void
  removeListener?: (event: string, handler: (...args: unknown[]) => void) => void
}
const injected = (): Provider | undefined => (window as Window & { ethereum?: Provider }).ethereum

/** Where this browser remembers the connected wallet, to reconnect it after a reload (no keys). */
const LAST_WALLET = "typhoon.bnb.wallet"
/** Names that older BNB vaults kept in this browser before names were saved on-chain. */
const localProfiles = (owner: string): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(`typhoon:97:${REGISTRY.toLowerCase()}:${owner}:profiles`) || "{}")
  } catch {
    return {}
  }
}
/** How far after its proving block a payment is looked for: the pool refuses older proofs. */
const LANDING_BLOCKS = 256
const GWEI = 1_000_000_000n
/** How many payments one history read covers. */
const HISTORY_PAGE = 10
/** At most this many agent key generations are tried to find the current one. */
const MAX_GENERATIONS = 512n
const USDC_DECIMALS = 18

const readProvider = new JsonRpcProvider(RPC_URL, 97, { staticNetwork: true, batchMaxCount: 20, cacheTimeout: -1 })
const read = (address: string, abi: string[]) => new Contract(address, abi, readProvider)
const registryRead = read(REGISTRY, REGISTRY_ABI)
const marketsRead = read(MARKETS, MARKETS_ABI)
/** Multicall3, at the same address on every chain. */
const multicallRead = read("0xcA11bde05977b3631167028862bE2a173976CA11", MULTICALL_ABI)
/** Whether the markets keep a price for each token looked up, by its hex address. */
const pricedTokens = new Map<string, boolean | "loading">([[`0x${BigInt(USDC).toString(16)}`, true]])

/** The agent's payments so far, counted on the registry by the slots only its viewing key gives. */
const countPayments = (identityKey: bigint): Promise<bigint> =>
  paymentCount(async (indices) => [...(await registryRead.written(indices.map((i) => slotOf(identityKey, i))))])
/** Transaction `index`'s record, opened, and what its trade really brought. */
async function readRecord(identityKey: bigint, index: bigint): Promise<AgentRecord & { fill: bigint }> {
  const [salt, words, fill] = await registryRead.record(slotOf(identityKey, index))
  return { ...openRecord(identityKey, index, BigInt(salt), [...words].map(BigInt)), fill: BigInt(fill) }
}
/** What a transaction's own record says of the trade it made, if it was one. */
function tradeRow(previous: AgentRecord, record: AgentRecord): Partial<AgentTx> {
  const p = record.trading?.pending
  if (!p || p.kind === PENDING_NONE) return {}
  if (p.kind === PENDING_SELL) return { kind: "app", trade: "sell", out: [{ token: p.token, amount: p.amount, decimals: tokenDecimals(p.token) }], back: [BigInt(USDC)] }
  const cost = (r: AgentRecord) => r.trading?.positions.find((x) => x.token === p.token)?.cost ?? 0n
  // Costs are in dollars of 6 decimals.
  const paid = (cost(record) - cost(previous)) * 10n ** BigInt(USDC_DECIMALS - 6)
  return { kind: "app", trade: "buy", out: paid > 0n ? [{ token: BigInt(USDC), amount: paid, decimals: USDC_DECIMALS }] : [], back: [p.token] }
}

const SETTLE = new Interface(["function withdrawWithComputeSettle(uint256[] facts,uint256[] payload,bytes rest)"])
/** A withdrawal's public side, from its transaction: the token, the amount and who received it. */
function withdrawalRow(data: string): Partial<AgentTx> {
  if (!data.startsWith(SETTLE.getFunction("withdrawWithComputeSettle")!.selector)) return {}
  const [, payload] = SETTLE.decodeFunctionData("withdrawWithComputeSettle", data)
  const token = BigInt(payload[3])
  return { kind: "wallet", to: BigInt(payload[5]), out: [{ token, amount: BigInt(payload[4]), decimals: tokenDecimals(token) }] }
}

const GENESIS = (): AgentRecord & { fill: bigint } => ({ state: decodeSpendState(Array(11).fill(0n)), fill: 0n })

/**
 * The trading agent's standing: its record under the rules in force, at the kept prices, its last
 * trade booked at `fill`, as the agent's next transaction books it (as store.tsx `readTrading`).
 */
async function readTrading(
  vault: string,
  saved: TradingRules | undefined,
  record: TradingRecord | undefined,
  fill: bigint
): Promise<TradingSnapshot | undefined> {
  const [block, savedAt] = await Promise.all([
    readProvider.getBlock("latest"),
    read(vault, VAULT_ABI).guardrailsSavedAt().then(BigInt),
  ])
  const now = BigInt(block!.timestamp)
  const rules = effectiveRules(record?.rules, saved, savedAt, now)
  if (!rules) return undefined
  const current = record ?? freshRecord(rules, now)
  const markets = new Map<bigint, MarketView>()
  const markedAt: Record<string, bigint> = {}
  const list = current.positions.map((p) => ({ token: p.token, address: getAddress("0x" + p.token.toString(16).padStart(40, "0")) }))
  // Prices as the agent's next transaction finds them: brought up to date, then read, in one call that
  // changes nothing on-chain.
  const calls = list.flatMap(({ address }) =>
    (["refresh(address)", "market", "updatedAt"] as const).map((name) => ({
      target: MARKETS,
      allowFailure: true,
      callData: marketsRead.interface.encodeFunctionData(name, name === "market" ? [address, 0n] : [address]),
    }))
  )
  const results = calls.length ? await multicallRead.aggregate3.staticCall(calls) : []
  list.forEach(({ token }, i) => {
    const [, market, updatedAt] = results.slice(3 * i, 3 * i + 3)
    // No price at all (a pool too young or gone): the position is shown at its cost.
    if (!market.success || !updatedAt.success) return
    const [m] = marketsRead.interface.decodeFunctionResult("market", market.returnData)
    const [at] = marketsRead.interface.decodeFunctionResult("updatedAt", updatedAt.returnData)
    markets.set(token, { markX128: BigInt(m.mark), depthUsd: BigInt(m.depth), hasDepth: m.hasDepth })
    markedAt[`0x${token.toString(16)}`] = BigInt(at)
  })
  const appliesAt = fullyAppliesAt(record?.rules, savedAt, now)
  return {
    view: tradingView(current, rules, now, markets, USDC_DECIMALS, record && record.pending.kind !== PENDING_NONE ? fill : 0n),
    ...(appliesAt !== undefined && saved ? { saved, appliesAt } : {}),
    fresh: !record,
    now,
    lastAt: current.lastAt,
    markedAt,
  }
}

// ---- The session (tab memory only), as in store.tsx ----

interface BnbExtra {
  /** The connected wallet's address (checksummed). */
  wallet?: string
  /** The connect signature's hash: every agent key comes from it. */
  seedHex?: string
  /** The vault's address (checksummed). */
  vaultAddress?: string
  /** The agent key generation in use (`agentWalletOf`). */
  generation?: bigint
  /** The selected vault’s seed, distinct from the wallet’s connect seed. */
  vaultSeed?: string
  /** The saved recipients' names, by address. */
  contacts?: Contact[]
  /** The contacts as saved on-chain (to know whether a save must replace them). */
  savedContacts?: string[]
  /** A private agent's owner key (`ownerWalletOf`); undefined for an agent linked to the wallet. */
  ownerKey?: Wallet
}

const freshDraft = (): Draft => ({
  ...defaultDraft({ chainId: BNB_TESTNET, registry: REGISTRY }),
  window: BLOCKS_PER_DAY.toString(),
  rules: [{ token: WBNB, perTx: "0.001", perWindow: "0.005" }],
})

let session: Session = { draft: freshDraft() }
let extra: BnbExtra = {}
let activity: ActivityEntry[] = []
let version = 0
const listeners = new Set<() => void>()
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}
const force = () => {
  version++
  listeners.forEach((l) => l())
}
const selectedLabel = () => session.vaults?.find((v) => v.address === session.vault)?.label
const log = (e: Omit<ActivityEntry, "id" | "at">) => {
  activity = [{ ...e, agent: e.agent ?? (selectedLabel() || undefined), id: activity.length + 1, at: new Date() }, ...activity]
  force()
}
const tokenLookups = new Map<string, TokenLookup>()
function tokenDecimals(token: bigint): number {
  const hex = `0x${token.toString(16)}`
  const l = tokenLookups.get(hex)
  return findKnownToken(BNB_TESTNET, REGISTRY, hex)?.decimals ?? (l?.state === "ok" ? l.decimals : 18)
}

/** A wallet or contract error in plain words. */
function errorText(e: unknown): string {
  const err = e as { code?: string | number; shortMessage?: string; reason?: string; message?: string; info?: { error?: { code?: number } } }
  if (err?.code === 4001 || err?.code === "ACTION_REJECTED" || err?.info?.error?.code === 4001) return "You cancelled the request in your wallet."
  const reason = err?.reason ?? err?.shortMessage ?? err?.message ?? String(e)
  const ty = /TY_[A-Z_]+/.exec(reason)?.[0]
  if (ty === "TY_VAULT_EXISTS") return "That owner already has an agent. Refresh the Agents page before trying again."
  if (ty === "TY_OWNER_SIGNATURE") return "The wallet’s signature didn’t match. Try again with the same wallet."
  if (/insufficient funds/i.test(reason)) return "Your wallet doesn’t have enough test BNB for the network fee. Get some from the BNB testnet faucet."
  if (e instanceof Error && !("code" in e) && !reason.startsWith("TY_")) return reason
  return ty ? `The network refused it (${ty}).` : "Something went wrong. Check your wallet and try again."
}

export function BnbProvider({ children }: { children: React.ReactNode }) {
  React.useSyncExternalStore(subscribe, () => version)
  const [status, setStatusState] = React.useState<Partial<Record<StatusKey, Status>>>({})
  const [busy, setBusy] = React.useState<Partial<Record<StatusKey, boolean>>>({})
  const loadId = React.useRef(0)
  const [creation, setCreation] = React.useState<CreateProgress>()
  const [loading, setLoading] = React.useState(false)
  const [restoring, setRestoring] = React.useState(() => Boolean(localStorage.getItem(LAST_WALLET) && injected()))
  const [switching, setSwitching] = React.useState(false)
  const [wrongChain, setWrongChain] = React.useState(false)
  const [historyReading, setHistoryReading] = React.useState(false)
  const [funding, setFunding] = React.useState<FundProgress>()

  const setStatus = (key: StatusKey, text: string, kind: Status["kind"]) => setStatusState((s) => ({ ...s, [key]: { kind, text } }))
  const clearStatus = (key: StatusKey) => setStatusState((s) => ({ ...s, [key]: undefined }))
  async function track<T>(key: StatusKey, run: () => Promise<T>): Promise<T | undefined> {
    setBusy((b) => ({ ...b, [key]: true }))
    clearStatus(key)
    try {
      return await run()
    } catch (e) {
      setStatus(key, errorText(e), "err")
      return undefined
    } finally {
      setBusy((b) => ({ ...b, [key]: false }))
    }
  }

  async function signer(): Promise<JsonRpcSigner> {
    const raw = injected()
    if (!raw) throw new Error("Open Typhoon in a browser with an EVM wallet, such as MetaMask.")
    const provider = new BrowserProvider(raw, "any")
    if ((await provider.getNetwork()).chainId !== 97n) {
      setWrongChain(true)
      throw new Error("Switch your wallet to BNB Chain testnet.")
    }
    const s = await provider.getSigner()
    if (extra.wallet && getAddress(await s.getAddress()) !== extra.wallet) throw new Error("Your wallet switched accounts. Reconnect to continue.")
    return s
  }

  async function switchChain(): Promise<void> {
    const raw = injected()
    if (!raw) return
    setSwitching(true)
    try {
      await raw.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0x61" }] })
    } catch (e) {
      if ((e as { code?: number }).code !== 4902) throw e
      await raw.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: "0x61",
            chainName: "BNB Smart Chain Testnet",
            nativeCurrency: { name: "Test BNB", symbol: "tBNB", decimals: 18 },
            rpcUrls: [RPC_URL],
            blockExplorerUrls: ["https://testnet.bscscan.com"],
          },
        ],
      })
    } finally {
      setSwitching(false)
    }
    setWrongChain(false)
  }

  /** The pool and program this app trusts are the ones the registry uses. */
  async function checkDeployment(): Promise<void> {
    const [pool, allowed] = await Promise.all([registryRead.pool(), read(POOL, POOL_ABI).programAllowed(TYPHOON_PROGRAM)])
    if (getAddress(pool) !== POOL || allowed !== true) throw new Error("This Typhoon deployment doesn’t match the app. Reload the page.")
  }

  const discover = (owner: string, root?: string) => discoverVaults(owner, root, (address) => registryRead.vaultOf(address))

  /** List all agents, but open balances, policy and setup keys only for the selected address. */
  async function load(target = extra.vaultAddress): Promise<void> {
    const owner = extra.wallet
    if (!owner) return
    const root = extra.seedHex
    const id = ++loadId.current
    const stale = () => id !== loadId.current || owner !== extra.wallet || root !== extra.seedHex
    const { vaults } = await discover(owner, root)
    if (stale()) return
    // Like Starknet, restore the last selected agent. A linked vault can change the
    // list order, so remember the address instead of the position.
    const selectionKey = `typhoon.vault-selected:${BNB_TESTNET}:${REGISTRY}:${owner}`
    let preferred = target
    if (!preferred && root) {
      try {
        preferred = localStorage.getItem(selectionKey) ?? undefined
      } catch {
        // Storage can be blocked.
      }
    }
    const requested = vaults.findIndex((row) => row.address === preferred)
    if (target && requested < 0) throw new Error("This agent isn’t visible on the network yet. Refresh Agents before trying again.")
    if (!vaults.length) {
      session = { owner: session.owner, seed: session.seed, draft: freshDraft(), vaults: [] }
      extra = { wallet: owner, seedHex: root }
      force()
      return
    }
    const summaries = await Promise.all(vaults.map(async (row, index) => {
      const vault = read(row.address, VAULT_ABI)
      const [agent, paused, gv, commitment, name] = await Promise.all([
        vault.agent(), vault.paused(), vault.guardrailsVersion(), vault.viewingCommitment(), vault.getName(),
      ])
      let seed = row.seed
      // Linked agents made before separate vault seeds used the wallet seed directly.
      if (seed && !row.ownerKey && viewingCommitment(viewingKeyOf(seed)) !== commitment) seed = root
      const stored = (seed && await openName(seed, [...name])) || localProfiles(owner)[row.address] || defaultVaultLabel(index)
      const profile = decodeProfile(stored)
      const entry: VaultEntry = {
        index,
        address: BigInt(row.address),
        label: profile.label,
        avatar: profile.avatar ?? defaultAvatar(index),
        hasAgent: getAddress(agent) !== ZeroAddress,
        paused,
        linked: !row.ownerKey,
        guardrailsVersion: BigInt(gv) - 1n,
      }
      return { entry, seed, vault, agent, gv, commitment }
    }))
    if (stale()) return
    const firstMatching = summaries.findIndex(({ seed, commitment }) => seed && viewingCommitment(viewingKeyOf(seed)) === commitment)
    const index = requested >= 0 ? requested : Math.max(0, firstMatching)
    const { address: found, ownerKey } = vaults[index]
    const { entry, seed, vault, agent, gv, commitment } = summaries[index]
    const { paused } = entry
    const [linked, nonce, policyHash, encrypted, contactWords, agentsPaused, block, poolKey] =
      await Promise.all([
        vault.linkedWallet(),
        vault.ownerNonce(),
        vault.policyHash(),
        registryRead.encryptedPolicy(found),
        registryRead.getContacts(found),
        registryRead.agentsPaused(),
        readProvider.getBlockNumber(),
        read(POOL, POOL_ABI).viewingPublicKeys(BigInt(found)).catch(() => undefined),
      ])
    const k = seed ? viewingKeyOf(seed) : undefined
    const keyOk = k !== undefined && viewingCommitment(k) === commitment
    const words = keyOk ? await openPolicy(k, policyHash, encrypted) : undefined
    if (stale()) return
    const fresh = extra.vaultAddress !== found
    if (fresh) {
      session = { owner: session.owner, seed: session.seed, draft: freshDraft(), creatingVault: session.creatingVault }
      extra = { wallet: owner, seedHex: root }
      setStatusState({})
    }
    if (root && target && fresh) {
      try {
        localStorage.setItem(selectionKey, found)
      } catch {
        // The selection still works for this tab.
      }
    }
    extra.vaultAddress = found
    extra.ownerKey = ownerKey
    extra.vaultSeed = keyOk ? seed : undefined
    const set = BigInt(gv) > 1n
    session.vaults = summaries.map((s) => s.entry)
    session.vaultIndex = index
    session.vault = BigInt(found)
    session.currentBlock = BigInt(block)
    session.version = entry.guardrailsVersion
    session.registryState = { agentsPaused }
    session.poolPublicKey = poolKey === undefined ? undefined : BigInt(poolKey)
    session.info = {
      owner: BigInt(extra.ownerKey?.address ?? owner),
      registry: BigInt(REGISTRY),
      pool: BigInt(POOL),
      viewingPublicKey: keyOk ? publicViewingKey(k) : 0n,
      agentPublicKey: BigInt(agent),
      paused,
      ownerNonce: BigInt(nonce),
      ownerAddress: BigInt(linked),
    }
    const bytes = encrypted as string
    session.encrypted = {
      ephemeralPubkey: BigInt(bytes.slice(0, 26)),
      salt: 0n,
      commitment: BigInt(policyHash),
      ciphertext: Array.from({ length: Math.floor((bytes.length - 26) / 64) }, (_, i) => BigInt("0x" + bytes.slice(26 + 64 * i, 90 + 64 * i))),
    }
    session.viewingKeyError = seed && !keyOk
      ? "This vault uses a different viewing key. Signing again won’t open its private balance or guardrails."
      : undefined
    if (!keyOk || !words) {
      session.viewingKey = undefined
      session.limits = undefined
      session.trading = undefined
      session.balances = undefined
      force()
      return
    }
    session.viewingKey = k
    // The agent key in use: the generation whose address the vault names.
    if (extra.generation === undefined || agentWalletOf(seed!, extra.generation).address !== getAddress(agent)) {
      extra.generation = undefined
      for (let g = 0n; g <= BigInt(nonce) && g <= MAX_GENERATIONS; g++) {
        if (agentWalletOf(seed!, g).address === getAddress(agent)) {
          extra.generation = g
          break
        }
      }
    }
    // The saved guardrails and spend record, opened with the viewing key.
    const policy = decodeGuardrails(words)
    const names = openContacts(k!, [...contactWords])
    extra.savedContacts = [...contactWords]
    extra.contacts = policy.recipients.map((address, i) => ({ address, name: names[i] ?? "" })).filter((c) => c.name)
    const identityKey = identityKeyOf(k!, found)
    const payments = await countPayments(identityKey)
    const { state, trading: record, fill } = payments > 0n ? await readRecord(identityKey, payments - 1n) : GENESIS()
    const trading = policy.trading || record ? await readTrading(found, policy.trading, record, fill) : undefined
    if (stale()) return
    session.trading = trading
    session.limits = computeLimits(policy, state, { block: BigInt(block), paused, agentActive: entry.hasAgent, agentsPaused })
    session.limitDecimals = Object.fromEntries(policy.tokenRules.map((r) => [`0x${r.token.toString(16)}`, tokenDecimals(r.token)]))
    if (fresh || (!session.draftDirty && session.guardrailsShown !== BigInt(gv))) {
      session.draft = set ? guardrailsToDraft(policy, BigInt(block), tokenDecimals, extra.contacts) : freshDraft()
      session.draftDirty = false
      session.draftSaved = set
      session.guardrailsShown = BigInt(gv)
    }
    force()
    // The private balance, read from the pool the way the agent reads it (it can take a few seconds).
    try {
      const reader = session.poolPublicKey ? await PoolReader.at(httpRpc(RPC_URL, { batchSize: 20 }), POOL) : undefined
      const held = await Promise.all(
        BNB_TOKENS.map(async (x) => ({
          token: x.address,
          amount: reader ? await spendableBalance(reader, BigInt(found), k!, x.address) : 0n,
          decimals: x.decimals ?? 18,
        }))
      )
      if (stale() || extra.vaultAddress !== found) return
      // In whole gwei: setting up an agent leaves 1 wei in its balance, which is not money to show.
      session.balances = held.map((x) => ({ ...x, amount: x.amount - (x.amount % GWEI) })).filter((x) => x.amount > 0n)
      session.balancesFailed = false
    } catch {
      if (stale()) return
      session.balancesFailed = true
    }
    force()
  }

  async function refresh(): Promise<void> {
    try {
      await load()
    } catch (e) {
      setStatus("connect", errorText(e), "err")
    }
  }

  /** The one signature every key comes from: asked once, then kept in this browser for the wallet. */
  async function openAgents(): Promise<boolean> {
    if (extra.seedHex && session.seed) return true
    if (extra.wallet && openSavedSeed(extra.wallet)) {
      force()
      return true
    }
    const s = await signer()
    const owner = getAddress(await s.getAddress())
    const keys = keysTypedData(owner)
    const rs = rsOf(await s.signTypedData(keys.domain, keys.types, keys.message))
    if (owner !== extra.wallet) throw new Error("Your wallet switched accounts. Reconnect to continue.")
    extra.seedHex = seedFromRS(rs)
    session.seed = rs
    saveSeed(owner, rs)
    force()
    return true
  }

  async function connectWallet(): Promise<void> {
    await track("connect", async () => {
      const raw = injected()
      if (!raw) throw new Error("Open Typhoon in a browser with an EVM wallet, such as MetaMask.")
      await raw.request({ method: "eth_requestAccounts" })
      if (BigInt((await raw.request({ method: "eth_chainId" })) as string) !== 97n) await switchChain()
      await checkDeployment()
      const s = await signer()
      extra.wallet = getAddress(await s.getAddress())
      session.owner = BigInt(extra.wallet)
      localStorage.setItem(LAST_WALLET, extra.wallet)
      setLoading(true)
      force()
      try {
        try {
          await openAgents()
        } catch (e) {
          // Without the signature the agents stay locked (the page offers to sign again).
          if (!/cancel/i.test(errorText(e))) throw e
        }
        await load()
      } finally {
        setLoading(false)
      }
      log({ label: "Wallet connected", kind: "info", agent: "" })
    })
  }

  // Reconnects the wallet used last, without a prompt; the agents stay locked until it signs.
  React.useEffect(() => {
    const last = localStorage.getItem(LAST_WALLET)
    const raw = injected()
    if (!last || !raw) return
    void (async () => {
      try {
        const accounts = (await raw.request({ method: "eth_accounts" })) as string[]
        const chain = BigInt((await raw.request({ method: "eth_chainId" })) as string)
        if (!accounts.some((a) => getAddress(a) === getAddress(last))) return
        extra.wallet = getAddress(last)
        session.owner = BigInt(extra.wallet)
        openSavedSeed(extra.wallet)
        if (chain !== 97n) setWrongChain(true)
        else await load()
      } catch (e) {
        setStatus("connect", errorText(e), "err")
      } finally {
        setRestoring(false)
        force()
      }
    })()
    const reset = (accounts: unknown) => {
      if (!extra.wallet || (Array.isArray(accounts) && accounts[0]?.toLowerCase() === extra.wallet.toLowerCase())) return
      setCreation(undefined)
      setStatusState({})
      session = { draft: freshDraft() }
      extra = {}
      force()
      void connectWallet()
    }
    const onChain = (id: unknown) => setWrongChain(BigInt(id as string) !== 97n)
    raw.on?.("accountsChanged", reset)
    raw.on?.("chainChanged", onChain)
    return () => {
      raw.removeListener?.("accountsChanged", reset)
      raw.removeListener?.("chainChanged", onChain)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function unlock(): Promise<void> {
    await track("connect", async () => {
      await openAgents()
      await load()
    })
  }

  /** Disconnects for good: forgets the wallet and the signature this browser saved for it. */
  async function disconnectWallet(): Promise<void> {
    if (extra.wallet) forgetSeed(extra.wallet)
    localStorage.removeItem(LAST_WALLET)
    session = { draft: freshDraft() }
    extra = {}
    activity = []
    setStatusState({})
    setCreation(undefined)
    force()
  }

  /** Sends one owner transaction and waits until it succeeded on-chain. */
  async function sendTx(run: (s: JsonRpcSigner) => Promise<{ hash: string; wait: () => Promise<unknown> }>): Promise<string> {
    const s = await signer()
    const tx = await run(s)
    const receipt = (await tx.wait()) as { status?: number } | null
    if (!receipt || receipt.status !== 1) throw new Error("The transaction didn’t go through. Nothing changed.")
    return tx.hash
  }

  /** Waits until the read node has a relayed transaction, and checks it succeeded. */
  async function relayed(body: OwnerRelay): Promise<string> {
    const hash = await relayOwner(body)
    const receipt = await readProvider.waitForTransaction(hash, 1, 120_000)
    if (!receipt || receipt.status !== 1) throw new Error("The change didn’t go through. Nothing changed.")
    return hash
  }

  /**
   * One owner change: from the wallet for an agent linked to it; for a private agent, signed here by
   * its owner key (no wallet prompt) and sent by the paymaster.
   */
  async function ownerChange(
    vault: string,
    linked: (s: JsonRpcSigner) => Promise<{ hash: string; wait: () => Promise<unknown> }>,
    signed: (key: Wallet, nonce: bigint) => Promise<OwnerRelay>
  ): Promise<string> {
    const key = extra.ownerKey
    if (!key) return sendTx(linked)
    const nonce = BigInt(await read(vault, VAULT_ABI).ownerNonce())
    return relayed(await signed(key, nonce))
  }

  /** The vault's owner as the setup file names it: the owner key of a private agent, else the wallet. */
  const vaultOwner = () => extra.ownerKey?.address ?? extra.wallet!

  async function createVault(label = "", mode: "private" | "linked" = "linked", avatar?: AvatarCode): Promise<void> {
    if (creation?.state === "running" || busy.vault) return
    const connectedWallet = extra.wallet
    const known = session.vaults ?? []
    const index = known.length
    const name = label.trim() || defaultVaultLabel(index)
    const face = avatar ?? defaultAvatar(index)
    const step = (next: Extract<CreateProgress, { state: "running" }>["step"]) =>
      setCreation({ index, agent: name, avatar: face, state: "running", step: next })
    let created: string | undefined
    let submitted = false
    try {
      setBusy((b) => ({ ...b, vault: true }))
      clearStatus("vault")
      step({ step: "preparing" })
      if (!extra.seedHex) {
        step({ step: "wallet-keys" })
        await openAgents()
      }
      const root = extra.seedHex!
      const wallet = extra.wallet!
      // Match Starknet: check reproducibility only when creating the first agent.
      if (index === 0) {
        const s = await signer()
        step({ step: "wallet-keys" })
        const keys = keysTypedData(wallet)
        const confirmed = seedOf(await s.signTypedData(keys.domain, keys.types, keys.message))
        if (wallet !== extra.wallet || root !== extra.seedHex) return
        if (confirmed !== root) {
          // A signature saved in this browser that the wallet doesn't give again is dropped (as on Starknet).
          const saved = savedSeed(wallet)
          if (saved && seedFromRS(saved) === extra.seedHex) {
            forgetSeed(wallet)
            extra.seedHex = undefined
            session.seed = undefined
            throw new Error("The signature saved in this browser didn’t match your wallet’s, so it was cleared. Nothing was created. Try again.")
          }
          throw new Error("Your wallet signs differently each time, so it can’t hold an agent’s keys. Use another wallet.")
        }
      }
      const { vaults, nextPrivate } = await discover(wallet, root)
      if (wallet !== extra.wallet || root !== extra.seedHex) return
      // A previous confirmation or another tab may have created an agent since the form opened.
      if (vaults.length !== known.length || vaults.some((v) => !known.some((entry) => entry.address === BigInt(v.address)))) {
        await load()
        throw new Error("Your agent list changed. Check Agents before creating another one.")
      }
      if (mode === "linked" && known.some((v) => v.linked)) throw new Error("This wallet already has a linked agent. Choose Private for another agent.")
      const seed = mode === "private" ? privateSeed(root, nextPrivate) : linkedSeed(root)
      const ownerKey = mode === "private" ? ownerWalletOf(seed) : undefined
      const owner = ownerKey?.address ?? wallet
      const k = viewingKeyOf(seed)
      const agent = agentWalletOf(seed, 0n)
      // Every vault starts with rules that let nothing out, until the owner saves guardrails.
      const sealed = await sealPolicy(
        k,
        encodeGuardrails({ expiryBlock: 0n, windowBlocks: BLOCKS_PER_DAY, maxTxsPerWindow: 0, allowWithdraw: false, enforceAllowlist: false, tokenRules: [], recipients: [], protocols: [] })
      )
      const config = {
        owner,
        linkedWallet: ownerKey ? ZeroAddress : wallet,
        agent: agent.address,
        viewingCommitment: viewingCommitment(k),
        policyCommitment: sealed.commitment,
        name: await sealName(seed, encodeProfile(name, face)),
      }
      let tx: { hash: string } | undefined
      let receipt: { status?: number | null; logs: readonly { topics: readonly string[]; data: string }[] } | null
      if (ownerKey) {
        // Signed here by the owner key and sent by the paymaster: the wallet never appears on-chain.
        const signature = await ownerKey.signTypedData(DOMAIN, CREATE_TYPES, { ...config, encrypted: sealed.encrypted, nonce: 0n })
        step({ step: "sending" })
        try {
          tx = { hash: await relayOwner({ action: "create", config, encrypted: sealed.encrypted, signature }) }
          submitted = true
          receipt = await readProvider.waitForTransaction(tx.hash, 1, 120_000)
        } catch (e) {
          // A lost relay response can still mean a mined transaction. Match this exact
          // request by its freshly blinded policy before offering the setup file.
          const address = getAddress(await registryRead.vaultOf(owner))
          if (address === ZeroAddress || await read(address, VAULT_ABI).policyHash() !== sealed.commitment) {
            if (e instanceof TypeError) submitted = true
            throw e
          }
          created = address
          receipt = null
        }
      } else {
        const s = await signer()
        step({ step: "wallet-sign" })
        const signature = await s.signTypedData(DOMAIN, CREATE_TYPES, { ...config, encrypted: sealed.encrypted, nonce: 0n })
        step({ step: "wallet-send" })
        const sent = await new Contract(REGISTRY, REGISTRY_ABI, s).createVaultSigned(config, sealed.encrypted, signature)
        step({ step: "sending" })
        submitted = true
        tx = sent
        receipt = await sent.wait()
      }
      if (!created && !receipt) throw new Error("No confirmation yet.")
      if (receipt && receipt.status !== 1) {
        submitted = false
        throw new Error("The transaction didn’t go through. Nothing changed.")
      }
      const event = receipt?.logs
        .map((l: { topics: readonly string[]; data: string }) => {
          try {
            return registryRead.interface.parseLog(l)
          } catch {
            return null
          }
        })
        .find((e: { name?: string } | null) => e?.name === "VaultCreated")
      if (!created) {
        if (!event || getAddress(event.args.owner) !== owner || getAddress(event.args.agent) !== agent.address) {
          throw new Error("The receipt didn’t identify this agent.")
        }
        created = getAddress(event.args.vault)
      }
      if (extra.wallet !== wallet || extra.seedHex !== root) return
      step({ step: "finishing" })
      await load(created)
      if (extra.vaultAddress !== created || extra.vaultSeed !== seed || session.info?.agentPublicKey !== BigInt(agent.address)) {
        throw new Error("Refresh Agents to open the new account.")
      }
      session.handoff = setupFile({ agentKey: agent.privateKey, viewingKey: k, owner, vault: created, creationTx: tx?.hash })
      setCreation({ index: session.vaultIndex!, agent: name, avatar: face, state: "done" })
      log({ label: `${name} created`, kind: "ok", hash: tx?.hash, agent: name })
    } catch (e) {
      if (connectedWallet !== extra.wallet) return
      const message = created
        ? "The transaction succeeded. Refresh Agents to find this account and get its setup file. Don’t create it again."
        : submitted
          ? "We couldn’t confirm creation. Refresh Agents and check for this agent before trying again."
          : errorText(e)
      setCreation({ index, agent: name, avatar: face, state: "error", message, created: created !== undefined })
      setStatus("vault", message, "err")
    } finally {
      setBusy((b) => ({ ...b, vault: false }))
    }
  }

  /** The owner's draft as the policy the BNB derive enforces, refusing what it can't enforce yet. */
  function draftPolicy(d: Draft): Guardrails {
    const g = draftToGuardrails(d, session.currentBlock, {
      decimalsOf: (token) => (findKnownToken(BNB_TESTNET, REGISTRY, `0x${token.toString(16)}`)?.decimals ?? tokenDecimals(token)),
      nameOf: (token) => tokenName(`0x${token.toString(16)}`),
    })
    if (g.protocols.length || g.realWorld?.length) throw new Error("Apps and real-world purchases are coming soon on BNB Chain testnet.")
    if (g.tokenRules.length === 0 && !g.usdcMaxPerTx && !g.trading)
      throw new Error("Set a limit in dollars or for a token. Without one, your agent can’t pay anything.")
    for (const r of [...g.recipients, ...g.tokenRules.map((x) => x.token), ...(g.trading?.tokens ?? [])])
      if (r >= 1n << 160n) throw new Error(`${`0x${r.toString(16)}`} isn’t a BNB Chain address.`)
    return g
  }

  async function saveGuardrails(): Promise<void> {
    await track("guardrails", async () => {
      const vault = extra.vaultAddress
      const k = session.viewingKey
      if (!vault || k === undefined) throw new Error(session.viewingKeyError ?? "Open your agents first to see their guardrails.")
      const policy = draftPolicy(session.draft)
      const contacts = draftToContacts(session.draft)
      const sealed = await sealPolicy(k, encodeGuardrails(policy))
      const names = policy.recipients.map((r) => contacts.find((c) => c.address === r)?.name ?? "")
      const words = sealContacts(k, names)
      const policyMessage = async () => ({
        vault,
        commitment: sealed.commitment,
        encrypted: sealed.encrypted,
        contacts: words,
        version: await read(vault, VAULT_ABI).guardrailsVersion(),
      })
      const hash = await ownerChange(
        vault,
        async (s) => {
          const registry = new Contract(REGISTRY, REGISTRY_ABI, s)
          if (words.length === 0 && !extra.savedContacts?.length) return registry.replacePolicy(vault, sealed.commitment, sealed.encrypted)
          const signature = await s.signTypedData(DOMAIN, POLICY_TYPES, await policyMessage())
          return registry.replacePolicySigned(vault, sealed.commitment, sealed.encrypted, words, signature)
        },
        async (key) => ({
          action: "policy",
          vault,
          commitment: sealed.commitment,
          encrypted: sealed.encrypted,
          contacts: words,
          signature: await key.signTypedData(DOMAIN, POLICY_TYPES, await policyMessage()),
        })
      )
      session.draftDirty = false
      session.guardrailsShown = undefined
      await load()
      setStatus("guardrails", "Guardrails saved. They apply to the agent’s next payment.", "ok")
      log({ label: "Guardrails saved", kind: "ok", hash })
    })
  }

  async function agentControl(action: AgentAction): Promise<void> {
    await track("controls", async () => {
      const vault = extra.vaultAddress
      if (!vault) throw new Error("Pick an agent first.")
      if (action === "pause" || action === "unpause") {
        const stop = action === "pause"
        const hash = await ownerChange(
          vault,
          (s) => new Contract(vault, VAULT_ABI, s).setPaused(stop),
          async (key, nonce) => ({
            action: "pause",
            vault,
            paused: stop,
            signature: await key.signTypedData(vaultDomain(vault), PAUSE_TYPES, { paused: stop, nonce }),
          })
        )
        await load()
        log({ label: action === "pause" ? "Payments paused" : "Payments resumed", kind: "ok", hash })
        return
      }
      if (!extra.vaultSeed) throw new Error(session.viewingKeyError ?? "Open your agents first.")
      const next =
        action === "remove-agent" ? ZeroAddress : agentWalletOf(extra.vaultSeed, (session.info?.ownerNonce ?? 0n) + 1n)
      const to = typeof next === "string" ? next : next.address
      const hash = await ownerChange(
        vault,
        (s) => new Contract(vault, VAULT_ABI, s).rotateAgent(to),
        async (key, nonce) => ({
          action: "agent",
          vault,
          agent: to,
          signature: await key.signTypedData(vaultDomain(vault), AGENT_TYPES, { agent: to, nonce }),
        })
      )
      if (extra.vaultAddress !== vault) return
      session.handoff = undefined
      if (typeof next !== "string") {
        session.handoff = setupFile({ agentKey: next.privateKey, viewingKey: session.viewingKey!, owner: vaultOwner(), vault })
      }
      extra.generation = undefined
      await load()
      log({ label: action === "remove-agent" ? "Access key removed" : "New access key created", kind: "ok", hash })
    })
  }

  /** The current agent's setup file again, from the connect signature (nothing changes on-chain). */
  async function recoverKeys(): Promise<void> {
    await track("keys", async () => {
      if (!extra.seedHex) await openAgents()
      await load()
      const vault = extra.vaultAddress
      if (!vault || session.viewingKey === undefined) throw new Error(session.viewingKeyError ?? "This wallet has no agent to recover.")
      if (extra.generation === undefined) throw new Error("This agent has no access key. Create a new one first.")
      const agent = agentWalletOf(extra.vaultSeed!, extra.generation)
      session.handoff = setupFile({ agentKey: agent.privateKey, viewingKey: session.viewingKey, owner: vaultOwner(), vault })
      force()
      // As on Starknet: straight to the browser's downloads, so the owner only tells the agent it's there.
      const name = selectedLabel() ?? defaultVaultLabel(session.vaultIndex ?? 0)
      download(setupFileName(name, true), session.handoff)
      setStatus("keys", `Setup file downloaded. Tell ${name} it’s downloaded: it picks the file up by itself.`, "ok")
      log({ label: "Setup file regenerated", kind: "info" })
    })
  }

  async function loadAgent(): Promise<void> {
    await track("details", async () => {
      if (!extra.seedHex) await openAgents()
      await load()
    })
  }

  async function saveAgentProfile(index: number, label: string, avatar: AvatarCode): Promise<boolean> {
    const done = await track("controls", async () => {
      const vault = extra.vaultAddress
      if (!vault) throw new Error("Pick an agent first.")
      if (index !== session.vaultIndex || !extra.vaultSeed) throw new Error("Select and unlock this agent first.")
      const words = await sealName(extra.vaultSeed, encodeProfile(label, avatar))
      const hash = await ownerChange(
        vault,
        (s) => new Contract(vault, VAULT_ABI, s).setName(words),
        async (key, nonce) => ({
          action: "name",
          vault,
          name: words,
          signature: await key.signTypedData(vaultDomain(vault), NAME_TYPES, { name: words, nonce }),
        })
      )
      await load()
      log({ label: "Name and avatar saved", kind: "ok", hash })
      return true
    })
    return done === true
  }

  /**
   * The agent's payments, newest first, read as on Starknet (history.ts): each has its own record,
   * opened with the viewing key. It says what the agent had spent and the block it was proven at, so
   * the transaction is the one soon after whose `Settled` carries that slot.
   */
  async function readHistory(older?: boolean): Promise<void> {
    const vault = extra.vaultAddress
    const k = session.viewingKey
    if (!vault || k === undefined) return
    setHistoryReading(true)
    try {
      const identityKey = identityKeyOf(k, vault)
      const known = session.history ?? []
      const [count, tip] = await Promise.all([countPayments(identityKey).then(Number), readProvider.getBlockNumber()])
      const to = older && known.length ? known[known.length - 1].n - 1 : count
      const from = older || !known.length ? Math.max(0, to - HISTORY_PAGE) : known[0].n
      const records = await Promise.all(
        Array.from({ length: to - from + (from > 0 ? 1 : 0) }, (_, i) => readRecord(identityKey, BigInt(i + from - (from > 0 ? 1 : 0))))
      )
      if (from === 0) records.unshift(GENESIS())
      const states = records.map((r) => r.state)
      const found: AgentTx[] = await Promise.all(
        Array.from({ length: to - from }, async (_, i): Promise<AgentTx> => {
          const [previous, state] = [states[i], states[i + 1]]
          const proven = Number(state.lastBlock)
          const row: AgentTx = {
            n: from + i + 1,
            kind: "private",
            block: proven,
            out: spentBetween(previous, state).map((o) => ({ ...o, decimals: tokenDecimals(o.token) })),
            back: [],
            ...tradeRow(records[i], records[i + 1]),
          }
          // Without its transaction (the node keeps no old logs), the payment is still listed.
          try {
            const slot = slotOf(identityKey, BigInt(from + i))
            const [l] = await registryRead.queryFilter(registryRead.filters.Settled(slot), proven, Math.min(proven + LANDING_BLOCKS, tip))
            if (!l) return row
            const [b, tx] = await Promise.all([readProvider.getBlock(l.blockNumber), readProvider.getTransaction(l.transactionHash)])
            return { ...row, ...(tx && !row.trade ? withdrawalRow(tx.data) : {}), hash: l.transactionHash, block: l.blockNumber, time: b?.timestamp }
          } catch {
            return row
          }
        })
      )
      if (extra.vaultAddress !== vault) return
      const rows = found.reverse()
      session.history = older ? [...known, ...rows] : [...rows, ...known]
      session.historyFailed = false
    } catch {
      if (extra.vaultAddress === vault) session.historyFailed = true
    } finally {
      setHistoryReading(false)
      force()
    }
  }

  function tokenLookup(address: string): TokenLookup | undefined {
    try {
      const known = findKnownToken(BNB_TESTNET, REGISTRY, address)
      if (known) return { state: "ok", decimals: known.decimals ?? 18, symbol: known.symbol }
      return tokenLookups.get(`0x${BigInt(address.trim()).toString(16)}`)
    } catch {
      return undefined
    }
  }
  function lookupToken(address: string): void {
    let key: string
    try {
      key = `0x${BigInt(address.trim()).toString(16)}`
      if (BigInt(key) >= 1n << 160n) return
    } catch {
      return
    }
    if (tokenLookups.has(key)) return
    tokenLookups.set(key, { state: "loading" })
    force()
    const c = read(getAddress(`0x${key.slice(2).padStart(40, "0")}`), TOKEN_ABI)
    void Promise.all([c.decimals(), c.symbol()]).then(
      ([decimals, symbol]) => tokenLookups.set(key, { state: "ok", decimals: Number(decimals), symbol: String(symbol) }),
      () => tokenLookups.set(key, { state: "error" })
    ).finally(force)
  }
  function tokenName(address: string): string {
    const known = findKnownToken(BNB_TESTNET, REGISTRY, address)
    if (known) return known.symbol
    const l = tokenLookup(address)
    return l?.state === "ok" && l.symbol ? l.symbol : "this token"
  }

  /** What the wallet can add of a token; for WBNB, its BNB above a gas reserve too (wrapped when added). */
  async function walletBalance(token: bigint): Promise<string | undefined> {
    const wallet = extra.wallet
    if (!wallet || findKnownToken(BNB_TESTNET, REGISTRY, `0x${token.toString(16)}`) === undefined) return undefined
    try {
      if (token !== BigInt(WBNB))
        return formatUnits(await read(getAddress("0x" + token.toString(16).padStart(40, "0")), TOKEN_ABI).balanceOf(wallet), tokenDecimals(token))
      const [wrapped, native] = await Promise.all([read(WBNB, TOKEN_ABI).balanceOf(wallet), readProvider.getBalance(wallet)])
      return formatUnits(BigInt(wrapped) + (native > GAS_RESERVE ? native - GAS_RESERVE : 0n), 18)
    } catch {
      return undefined
    }
  }

  const heldFor = (vault: bigint, token: bigint) =>
    extra.wallet === undefined
      ? undefined
      : heldDeposits(() => localStorage, { chain: BNB_TESTNET, owner: BigInt(extra.wallet), vault, token })

  // As a STRK20 wallet on Starknet: the wallet deposits into its own Veil balance, then sends the
  // amount privately to the agent (fund.ts). The first time these are two steps the owner takes, so
  // nothing shows whose agent it is. The agent's vault never receives a public transfer.
  async function fundAgent(token: bigint, amountText: string): Promise<void> {
    const vault = session.vault
    const wallet = extra.wallet
    const root = extra.seedHex
    const raw = injected()
    if (funding?.state === "running" || vault === undefined || !wallet || !root || !raw) return
    const tag = { vault, agent: selectedLabel() ?? defaultVaultLabel(session.vaultIndex ?? 0) }
    const fail = (message: string) => {
      setFunding({ ...tag, state: "error", message })
      setStatus("fund", message, "err")
    }
    const known = findKnownToken(BNB_TESTNET, REGISTRY, `0x${token.toString(16)}`)
    if (!known) return fail("This token can’t be added on BNB Chain testnet.")
    let amount: bigint
    try {
      amount = parseUnits(amountText.trim(), known.decimals ?? 18)
    } catch {
      return fail("Enter an amount as a number, like 0.05.")
    }
    if (amount <= 0n) return fail("Enter an amount above 0.")
    const held = heldFor(vault, token)
    if (!held) return
    // The proof window opens on the click itself: after an await the browser would block it.
    const prover = openProverWindow(import.meta.env.BASE_URL)
    setBusy((b) => ({ ...b, fund: true }))
    clearStatus("fund")
    setFunding({ ...tag, state: "running", step: { step: "preparing" } })
    try {
      const vaultAddress = getAddress("0x" + vault.toString(16).padStart(40, "0"))
      const done = await fundFromWallet({
        raw,
        signer: await signer(),
        owner: wallet,
        root,
        vault: vaultAddress,
        token: { address: getAddress("0x" + token.toString(16).padStart(40, "0")), symbol: known.symbol, decimals: known.decimals ?? 18 },
        amount,
        held,
        reserved: (session.vaults ?? []).reduce(
          (sum, v) => (v.address === vault ? sum : sum + (heldFor(v.address, token)?.read()?.amount ?? 0n)),
          0n
        ),
        prover,
        stillSelected: () => session.vault === vault && extra.wallet === wallet && extra.seedHex === root,
        onStep: (step) => setFunding({ ...tag, state: "running", step }),
      })
      const moved = `${amountText.trim()} ${known.symbol}`
      if (done.sent === 0n) {
        // The first time: it waits in the owner's private balance, and the page offers to send it.
        log({ label: `Deposited ${moved} into your private balance`, kind: "ok", hash: done.hash, agent: tag.agent })
        setFunding(undefined)
        setStatus("fund", `Deposited ${moved}. Send it to ${tag.agent} next.`, "ok")
        toast.success(`${moved} deposited. Send it to ${tag.agent} next.`)
        return
      }
      log({ label: `Added ${moved}`, kind: "ok", hash: done.hash, agent: tag.agent })
      setFunding({ ...tag, state: "done", amount: amountText.trim(), symbol: known.symbol })
      setStatus("fund", `Added ${moved}.`, "ok")
      void refresh()
    } catch (e) {
      fail(e instanceof BnbFundError ? e.message : errorText(e))
    } finally {
      prover.close()
      setBusy((b) => ({ ...b, fund: false }))
    }
  }

  /** Test tokens from their faucet, once a day per wallet, in the owner's own wallet. */
  async function takeTestTokens(token: bigint): Promise<void> {
    const symbol = tokenName(`0x${token.toString(16)}`)
    setBusy((b) => ({ ...b, fund: true }))
    try {
      const address = getAddress("0x" + token.toString(16).padStart(40, "0"))
      const s = await signer()
      const wallet = getAddress(await s.getAddress())
      const faucet = new Contract(address, TOKEN_ABI, s)
      try {
        await faucet.faucet.staticCall(wallet)
      } catch {
        throw new Error(`This wallet already took its test ${symbol} today. Try again tomorrow.`)
      }
      await sendTx((x) => (faucet.connect(x) as Contract).faucet(wallet))
      toast.success(`Test ${symbol} added to your wallet.`)
    } catch (e) {
      toast.error(errorText(e))
    } finally {
      setBusy((b) => ({ ...b, fund: false }))
    }
  }

  function isPriced(address: bigint): boolean | undefined {
    const key = `0x${address.toString(16)}`
    const known = pricedTokens.get(key)
    if (known !== undefined) return known === "loading" ? undefined : known
    if (address >= 1n << 160n) return false
    pricedTokens.set(key, "loading")
    void marketsRead.poolOf(getAddress("0x" + address.toString(16).padStart(40, "0"))).then(
      (pool: string) => {
        pricedTokens.set(key, pool !== ZeroAddress)
        force()
      },
      () => pricedTokens.delete(key)
    )
    return undefined
  }

  /** The Trading page's controls, saved as a change to the saved guardrails (as on Starknet). */
  async function changeTrading(change: "ask" | "restart"): Promise<boolean> {
    if (!session.draftSaved || session.draftDirty || !session.draft.trading) {
      setStatus("trading", session.draftDirty ? "You have unsaved changes on the Guardrails page. Save or undo them first." : "Open your agent first, then try again.", "err")
      return false
    }
    const before = JSON.parse(JSON.stringify(session.draft)) as Draft
    const rules = session.draft.trading
    if (change === "ask") rules.mode = "ask"
    else rules.restart = (BigInt(rules.restart || "0") + 1n).toString()
    session.draftDirty = true
    session.draftSaved = false
    force()
    await saveGuardrails()
    if (session.draftDirty) {
      // Not saved: the draft goes back to the saved rules (why is in the save's own status).
      session.draft = before
      session.draftDirty = false
      session.draftSaved = true
      force()
      return false
    }
    setStatus("trading", change === "ask" ? "Done. Every buy now needs your OK." : "Restart saved. It applies once your wait for looser changes has passed.", "ok")
    return true
  }

  /**
   * Lets through one buy the trading rules held back (the agent's link): the owner signs it, and it is
   * left on the registry encrypted for the agent. A private agent's owner key signs here and the
   * paymaster sends it. A linked agent's approval is signed by the wallet, and goes through the
   * paymaster too: sent from the wallet, it would show when that owner's agent is about to trade.
   */
  async function approveTrade(request: TradeApprovalRequest): Promise<boolean> {
    const done = await track("approve", async () => {
      if (!extra.seedHex) await openAgents()
      const { vaults } = await discover(extra.wallet!, extra.seedHex)
      const row = vaults.find((v) => BigInt(v.address) === request.vault)
      if (!row?.seed) throw new Error("This request is for an agent of another wallet. Connect the wallet that owns it.")
      const commitment = await read(row.address, VAULT_ABI).viewingCommitment()
      const seed = [row.seed, extra.seedHex!].find((x) => viewingCommitment(viewingKeyOf(x)) === commitment)
      if (!seed) throw new Error("This wallet can’t open this agent. Reconnect it, then try again.")
      const label = session.vaults?.find((v) => v.address === request.vault)?.label ?? "Your agent"
      const identityKey = identityKeyOf(viewingKeyOf(seed), row.address)
      const { approvals, free } = await readApprovals(
        identityKey,
        async (slot) => [...(await registryRead.approval(slot))],
        (mark) => registryRead.approvalUsed(mark)
      )
      const now = BigInt((await readProvider.getBlock("latest"))!.timestamp)
      const until = (at: bigint) => new Date(Number(at) * 1000).toLocaleTimeString()
      const already = approvals.find((a) => a.token === request.token && !a.used && a.expiresAt > now && a.maxUsd >= request.maxUsdc)
      if (already) {
        setStatus("approve", `Already approved. ${label} can buy until ${until(already.expiresAt)}.`, "ok")
        return true
      }
      const approval = { vault: row.address, token: request.token, maxUsd: request.maxUsdc, expiresAt: now + APPROVAL_SECONDS }
      const by = row.ownerKey ?? (await signer())
      const left = await sealTradeApproval(identityKey, free, approval, (message) => by.signTypedData(DOMAIN, APPROVE_TRADE_TYPES, message))
      const hash = await relayed({ action: "approval", ...left })
      log({ label: "Buy approved", kind: "ok", hash, agent: label })
      setStatus("approve", `Approved. ${label} can make this buy within the next 30 minutes, once.`, "ok")
      return true
    })
    return done === true
  }

  const connected = extra.wallet !== undefined
  const vaultLabel = selectedLabel() ?? defaultVaultLabel(0)
  const value: TyphoonState = {
    settings: { chainId: BNB_TESTNET, registry: REGISTRY, pool: POOL, rpcUrl: RPC_URL },
    serviceWallet: () => undefined,
    openServiceWallets: async () => {},
    approvePurchase: async () => false,
    approveTrade,
    changeTrading,
    refreshTrading: refresh,
    readPurchaseApprovals: async () => undefined,
    session,
    connected,
    unsupportedNetwork: connected && wrongChain,
    loading,
    // As on Starknet, the agents open only with the connect signature (their keys come from it).
    locked: connected && !wrongChain && !loading && extra.seedHex === undefined,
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
    takeTestTokens,
    updateDraft: (fn, opts) => {
      fn(session.draft)
      if (!opts?.seed) {
        session.draftDirty = true
        session.draftSaved = false
      }
      force()
    },
    connectWallet,
    switchToMainnet: async () => {
      await switchChain()
      await refresh()
    },
    refresh,
    createVault,
    creation,
    clearCreation: () => setCreation(undefined),
    selectVault: async (index) => {
      const entry = session.vaults?.find((v) => v.index === index)
      if (!entry || creation?.state === "running" || Object.values(busy).some(Boolean)) return
      session.creatingVault = false
      await track("details", () => load(getAddress("0x" + entry.address.toString(16).padStart(40, "0"))))
    },
    setVaultPaused: async (index, paused) => {
      if (index === session.vaultIndex) await agentControl(paused ? "pause" : "unpause")
    },
    setCreatingVault: (on) => {
      if (creation?.state !== "running") {
        setCreation(undefined)
        clearStatus("vault")
      }
      session.creatingVault = on
      force()
    },
    saveAgentProfile,
    vaultLabel,
    recoverKeys,
    loadAgent,
    readHistory,
    historyReading,
    saveGuardrails,
    funding,
    fundAgent,
    heldDeposit: (token) =>
      session.vault === undefined ? undefined : waitingAmount(heldFor(session.vault, token)?.read()),
    keepDeposit: (token) => {
      if (session.vault !== undefined) heldFor(session.vault, token)?.write(undefined)
      toast("Kept in your private balance. It’s used first the next time you add funds.")
      force()
    },
    walletBalance,
    canFund: connected,
    clearFunding: () => setFunding(undefined),
    agentControl,
    hideHandoff: () => {
      session.handoff = undefined
      force()
    },
  }
  return <TyphoonContext.Provider value={value}>{children}</TyphoonContext.Provider>
}


