// The app's store on BNB Chain testnet: the same `TyphoonState` the Starknet store gives the pages
// (store.tsx), read from and written to Typhoon's BNB contracts (EVM-next/contracts). The pages are
// the same on both networks; what BNB can't do yet (dollar limits, apps, real-world purchases,
// trading) the pages show as "Coming soon" (`isBnb`). A private agent is owned by a key derived from
// the connect signature (`ownerWalletOf`): it signs every change and the paymaster sends it, so the
// owner's wallet never appears on-chain.
import * as React from "react"
import {
  BrowserProvider,
  Contract,
  JsonRpcProvider,
  ZeroAddress,
  type Wallet,
  getAddress,
  parseUnits as parseEth,
  type Eip1193Provider,
  type JsonRpcSigner,
} from "ethers"

import { type AvatarCode, decodeProfile, defaultAvatar, encodeProfile } from "@/lib/agent-profile"
import { BNB_TESTNET } from "@/lib/network-choice"
import { formatUnits } from "@/lib/units"
import { decodeGuardrails, decodeSpendState, encodeGuardrails, type Guardrails } from "../core/guardrails.ts"
import { computeLimits } from "../core/limits.ts"
import type { Contact } from "../core/contacts.ts"
import type { KeySeed } from "../core/keys.ts"
import { BLOCKS_PER_DAY, type Draft, defaultDraft, draftToContacts, draftToGuardrails, guardrailsToDraft } from "../guardrails"
import type { AgentTx } from "../history"
import { findKnownToken } from "../networks"
import {
  type ActivityEntry,
  type AgentAction,
  type CreateProgress,
  type FundProgress,
  type Session,
  type Status,
  type StatusKey,
  type TokenLookup,
  type TyphoonState,
  type VaultEntry,
  TyphoonContext,
  defaultVaultLabel,
} from "../store"
import {
  AGENT_TYPES,
  CREATE_TYPES,
  NAME_TYPES,
  PAUSE_TYPES,
  type OwnerRelay,
  discoverVaults,
  linkedSeed,
  ownerWalletOf,
  privateSeed,
  relayOwner,
  vaultDomain,
  DEPLOY_BLOCK,
  DOMAIN,
  POLICY_TYPES,
  POOL,
  POOL_ABI,
  REGISTRY,
  REGISTRY_ABI,
  RPC_URL,
  TOKEN_ABI,
  TYPHOON_PROGRAM,
  VAULT_ABI,
  WBNB,
  agentWalletOf,
  keysTypedData,
  openContacts,
  openName,
  openPolicy,
  openSpendState,
  sealContacts,
  sealName,
  sealPolicy,
  rsOf,
  seedFromRS,
  seedOf,
  setupFile,
  viewingCommitment,
  viewingKeyOf,
} from "./chain"
import { PoolReader, httpRpc, spendableBalance } from "./veil/index.js"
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
/** How many blocks one history read covers (public nodes cap `eth_getLogs` ranges). */
const LOG_SPAN = 40_000
/** At most this many agent key generations are tried to find the current one. */
const MAX_GENERATIONS = 512n
/** The derive's calldata must stay under 8 KB: about 80 listed wallets (EVM-next/README.md). */
const MAX_BNB_RECIPIENTS = 80

const readProvider = new JsonRpcProvider(RPC_URL, 97, { staticNetwork: true, batchMaxCount: 20, cacheTimeout: -1 })
const read = (address: string, abi: string[]) => new Contract(address, abi, readProvider)
const registryRead = read(REGISTRY, REGISTRY_ABI)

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
  /** The next history read's oldest block, for "older". */
  historyFrom?: number
  /** Funds sent to the vault that the agent has not made private yet. */
  waiting?: bigint
  /** A private agent's owner key (`ownerWalletOf`); undefined for an agent linked to the wallet. */
  ownerKey?: Wallet
}

const freshDraft = (): Draft => ({
  ...defaultDraft({ chainId: BNB_TESTNET, registry: REGISTRY }),
  window: BLOCKS_PER_DAY.toString(),
  allowWithdraw: false,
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
  const [funding, setFunding] = React.useState<FundProgress>()
  const loadId = React.useRef(0)
  const [creation, setCreation] = React.useState<CreateProgress>()
  const [loading, setLoading] = React.useState(false)
  const [restoring, setRestoring] = React.useState(() => Boolean(localStorage.getItem(LAST_WALLET) && injected()))
  const [switching, setSwitching] = React.useState(false)
  const [wrongChain, setWrongChain] = React.useState(false)
  const [historyReading, setHistoryReading] = React.useState(false)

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
    const index = target ? vaults.findIndex((row) => row.address === target) : 0
    if (index < 0) throw new Error("This agent isn’t visible on the network yet. Refresh Agents before trying again.")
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
    const { address: found, ownerKey } = vaults[index]
    const { entry, seed, vault, agent, gv, commitment } = summaries[index]
    const { paused } = entry
    const [linked, nonce, policyHash, [salt, counters], encrypted, contactWords, agentsPaused, block, poolKey, publicWbnb] =
      await Promise.all([
        vault.linkedWallet(),
        vault.ownerNonce(),
        vault.policyHash(),
        vault.spendState(),
        registryRead.encryptedPolicy(found),
        registryRead.getContacts(found),
        registryRead.agentsPaused(),
        readProvider.getBlockNumber(),
        read(POOL, POOL_ABI).viewingPublicKeys(BigInt(found)),
        read(WBNB, TOKEN_ABI).balanceOf(found),
      ])
    const k = seed ? viewingKeyOf(seed) : undefined
    const keyOk = k !== undefined && viewingCommitment(k) === commitment
    const words = keyOk ? await openPolicy(k, policyHash, encrypted) : undefined
    if (stale()) return
    const fresh = extra.vaultAddress !== found
    if (fresh) {
      session = { owner: session.owner, seed: session.seed, draft: freshDraft(), creatingVault: session.creatingVault }
      extra = { wallet: owner, seedHex: root }
      setFunding(undefined)
      setStatusState({})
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
    session.poolPublicKey = BigInt(poolKey)
    session.info = {
      owner: BigInt(extra.ownerKey?.address ?? owner),
      registry: BigInt(REGISTRY),
      pool: BigInt(POOL),
      viewingPublicKey: BigInt(poolKey),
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
    extra.waiting = BigInt(publicWbnb)
    session.waitingPublic = extra.waiting
    if (!keyOk || !words) {
      session.viewingKey = undefined
      session.limits = undefined
      session.balances = undefined
      if (seed) setStatus("details", "This agent was made with an earlier sign-in, so its keys can’t be opened here. Reconnect with the original wallet.", "err")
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
    const state = decodeSpendState(openSpendState(k!, found, BigInt(salt), [...counters].map(BigInt)))
    session.limits = computeLimits(policy, state, { block: BigInt(block), paused, agentActive: entry.hasAgent, agentsPaused })
    session.limitDecimals = { [`0x${BigInt(WBNB).toString(16)}`]: 18 }
    if (fresh || (!session.draftDirty && session.guardrailsShown !== BigInt(gv))) {
      session.draft = set ? guardrailsToDraft(policy, BigInt(block), () => 18, extra.contacts) : freshDraft()
      session.draftDirty = false
      session.draftSaved = set
      session.guardrailsShown = BigInt(gv)
    }
    force()
    // The private balance, read from the pool the way the agent reads it (it can take a few seconds).
    try {
      const spendable = session.poolPublicKey
        ? await spendableBalance(await PoolReader.at(httpRpc(RPC_URL, { batchSize: 20 }), POOL), BigInt(found), k!, BigInt(WBNB))
        : 0n
      if (stale() || extra.vaultAddress !== found) return
      session.balances = spendable > 0n ? [{ token: BigInt(WBNB), amount: spendable, decimals: 18 }] : []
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
    const s = await signer()
    const owner = getAddress(await s.getAddress())
    if (openSavedSeed(owner)) {
      force()
      return true
    }
    const keys = keysTypedData(owner)
    const rs = rsOf(await s.signTypedData(keys.domain, keys.types, keys.message))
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
      setFunding(undefined)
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
    setFunding(undefined)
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
      // The first agent's signature is asked once more: the keys are only safe to derive from it if
      // the wallet always signs it the same way.
      const s = await signer()
      const wallet = getAddress(await s.getAddress())
      step({ step: "wallet-keys" })
      const keys = keysTypedData(wallet)
      if (seedOf(await s.signTypedData(keys.domain, keys.types, keys.message)) !== extra.seedHex) {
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
      const root = extra.seedHex!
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
      const registry = new Contract(REGISTRY, REGISTRY_ABI, s)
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
        step({ step: "wallet-sign" })
        const signature = await s.signTypedData(DOMAIN, CREATE_TYPES, { ...config, encrypted: sealed.encrypted, nonce: 0n })
        step({ step: "wallet-send" })
        const sent = await registry.createVaultSigned(config, sealed.encrypted, signature)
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
            return registry.interface.parseLog(l)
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
    if (g.usdcMaxPerTx || g.recipientMaxUsdcPerTx?.some((x) => x !== 0n))
      throw new Error("Limits in dollars are coming soon on BNB Chain testnet. Set token limits instead.")
    if (g.protocols.length || g.realWorld?.length || g.trading)
      throw new Error("Apps, real-world purchases and trading are coming soon on BNB Chain testnet.")
    if (g.tokenRules.length === 0) throw new Error("Add a token limit. Without one, your agent can’t pay anything.")
    if (g.recipients.length > MAX_BNB_RECIPIENTS) throw new Error(`List at most ${MAX_BNB_RECIPIENTS} wallets on BNB Chain testnet.`)
    for (const r of [...g.recipients, ...g.tokenRules.map((x) => x.token)])
      if (r >= 1n << 160n) throw new Error(`${`0x${r.toString(16)}`} isn’t a BNB Chain address.`)
    return { ...g, allowWithdraw: false }
  }

  async function saveGuardrails(): Promise<void> {
    await track("guardrails", async () => {
      const vault = extra.vaultAddress
      const k = session.viewingKey
      if (!vault || k === undefined) throw new Error("Sign with your wallet first to open this agent’s guardrails.")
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
      if (!extra.vaultSeed) throw new Error("Unlock this agent with its original wallet first.")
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
      if (!vault || session.viewingKey === undefined) throw new Error("This wallet has no agent to recover.")
      if (extra.generation === undefined) throw new Error("This agent has no access key. Create a new one first.")
      const agent = agentWalletOf(extra.vaultSeed!, extra.generation)
      session.handoff = setupFile({ agentKey: agent.privateKey, viewingKey: session.viewingKey, owner: vaultOwner(), vault })
      force()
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

  /** The agent's guarded transfers (the registry's `Settled`), newest first. */
  async function readHistory(older?: boolean): Promise<void> {
    const vault = extra.vaultAddress
    if (!vault) return
    setHistoryReading(true)
    try {
      const tip = await readProvider.getBlockNumber()
      const to = older && extra.historyFrom !== undefined ? extra.historyFrom - 1 : tip
      const from = Math.max(DEPLOY_BLOCK, to - LOG_SPAN + 1)
      const logs = to < DEPLOY_BLOCK ? [] : await registryRead.queryFilter(registryRead.filters.Settled(vault), from, to)
      const found: AgentTx[] = await Promise.all(
        logs.map(async (l) => {
          const b = await readProvider.getBlock(l.blockNumber)
          const seq = Number((l as unknown as { args: [string, bigint] }).args[1])
          return { n: seq, kind: "private" as const, hash: l.transactionHash, block: l.blockNumber, time: b?.timestamp, out: [], back: [] }
        })
      )
      if (extra.vaultAddress !== vault) return
      const known = older ? (session.history ?? []) : (session.history ?? []).filter((x) => x.block < from)
      const merged = [...found, ...known.filter((x) => !found.some((f) => f.hash === x.hash))].sort((a, b) => b.block - a.block)
      session.history = merged
      session.historyFailed = false
      extra.historyFrom = older || extra.historyFrom === undefined ? from : Math.min(from, extra.historyFrom)
    } catch {
      if (extra.vaultAddress === vault) session.historyFailed = true
    } finally {
      setHistoryReading(false)
      force()
    }
  }

  async function walletBalance(token: bigint): Promise<string | undefined> {
    const owner = extra.wallet
    if (!owner) return undefined
    try {
      const address = getAddress(`0x${token.toString(16).padStart(40, "0")}`)
      const held = BigInt(await read(address, TOKEN_ABI).balanceOf(owner))
      return formatUnits(held, tokenDecimals(token))
    } catch {
      return undefined
    }
  }

  async function wrappableBnb(): Promise<bigint> {
    if (!extra.wallet) return 0n
    const native = await readProvider.getBalance(extra.wallet)
    const reserve = parseEth("0.002", 18)
    return native > reserve ? native - reserve : 0n
  }

  /** Only wrap the shortfall the owner saw before clicking the funding button. */
  async function fundAgent(token: bigint, amount: string, wrapBnb = 0n): Promise<void> {
    const vault = extra.vaultAddress
    if (!vault || session.vault === undefined) return
    const name = selectedLabel() ?? defaultVaultLabel(0)
    const ref = { vault: session.vault, agent: name }
    try {
      setFunding({ ...ref, state: "running", step: { step: "preparing" } })
      const address = getAddress(`0x${token.toString(16).padStart(40, "0")}`)
      const value = parseEth(amount.trim(), tokenDecimals(token))
      if (value <= 0n) throw new Error("Enter an amount above zero.")
      const s = await signer()
      const contract = new Contract(address, TOKEN_ABI, s)
      const held = BigInt(await contract.balanceOf(await s.getAddress()))
      if (address === WBNB && held < value) {
        if (value - held !== wrapBnb || wrapBnb > await wrappableBnb()) {
          throw new Error("Your wallet balance changed. Review the updated amount before trying again.")
        }
        setFunding({ ...ref, state: "running", step: { step: "wallet-send" } })
        const wrap = await contract.deposit({ value: wrapBnb })
        setFunding({ ...ref, state: "running", step: { step: "sending" } })
        await wrap.wait()
      } else if (held < value) throw new Error("Your wallet doesn’t hold that much.")
      setFunding({ ...ref, state: "running", step: { step: "wallet-send" } })
      const tx = await contract.transfer(vault, value)
      setFunding({ ...ref, state: "running", step: { step: "sending" } })
      const receipt = await tx.wait()
      if (!receipt || receipt.status !== 1) throw new Error("The transfer didn’t go through. Nothing changed.")
      setFunding({ ...ref, state: "running", step: { step: "finishing" } })
      await load()
      const symbol = tokenName(`0x${token.toString(16)}`)
      setFunding({ ...ref, state: "done", amount: amount.trim(), symbol })
      log({ label: `Added ${amount.trim()} ${symbol}`, kind: "ok", hash: tx.hash })
    } catch (e) {
      setFunding({ ...ref, state: "error", message: errorText(e) })
    }
  }

  function tokenDecimals(token: bigint): number {
    const hex = `0x${token.toString(16)}`
    const l = tokenLookups.get(hex)
    return findKnownToken(BNB_TESTNET, REGISTRY, hex)?.decimals ?? (l?.state === "ok" ? l.decimals : 18)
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

  const connected = extra.wallet !== undefined
  const vaultLabel = selectedLabel() ?? defaultVaultLabel(0)
  const value: TyphoonState = {
    settings: { chainId: BNB_TESTNET, registry: REGISTRY, pool: POOL, rpcUrl: RPC_URL },
    serviceWallet: () => undefined,
    openServiceWallets: async () => {},
    approvePurchase: async () => false,
    approveTrade: async () => false,
    changeTrading: async () => false,
    refreshTrading: async () => {},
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
    isPriced: () => false,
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
    walletBalance,
    wrappableBnb,
    canFund: true,
    clearFunding: () => setFunding(undefined),
    agentControl,
    hideHandoff: () => {
      session.handoff = undefined
      force()
    },
  }
  return <TyphoonContext.Provider value={value}>{children}</TyphoonContext.Provider>
}

/** Funds the owner sent to the vault that its agent hasn't made private yet (BNB only). */
export function useWaitingFunds(): bigint | undefined {
  React.useSyncExternalStore(subscribe, () => version)
  return extra.waiting
}

