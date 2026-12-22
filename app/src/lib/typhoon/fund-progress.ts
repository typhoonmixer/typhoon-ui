// Where a real-world service's money is, read from public chain data alone (no signature):
//
//   1. Bridging to Base: the Privacy Bridge's burns on Starknet (the outbound adapter's
//      BurnInitiated) whose CCTP DepositForBurn mints to the service's wallet on Base, and that
//      Circle has not minted on Base yet (Circle's attestation service, Iris, which browsers may
//      read: it answers with Access-Control-Allow-Origin *).
//   2. Available for Laso: the wallet's USDC balance on Base (core/evm.ts baseUsdcBalance).
//   3. Paid to Laso: the wallet's USDC transfers on Base to Laso's payee (LASO_PAY_TO, the address
//      the skill checks Laso's payment requests against: skill scripts/laso.js LASO.PAY_TO).
//
// Every read is optional: a node that declines or times out leaves that part unread, and the page
// still shows the rest.
import { hash } from "starknet"

import { BASE_USDC, PRIVACY_BRIDGE, cctpChain, protocolById } from "./core/index.ts"
import { PUBLIC_RPC } from "./deployments.ts"

/** Where Laso is paid on Base (skill/typhoon-agentic-wallet/scripts/laso.js, LASO.PAY_TO). */
export const LASO_PAY_TO = "0x3291e96b3bff7ed56e3ca8364273c5b4654b2b37"

/** Base nodes, tried in order: the skill's public node, then one that serves longer log ranges. */
export const BASE_LOG_RPCS: readonly string[] = ["https://mainnet.base.org", "https://base-rpc.publicnode.com"]

/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

/** How far back Base logs are read: about 7 days (2 s blocks). */
export const BASE_LOOKBACK_BLOCKS = 300_000
/** The largest block range one eth_getLogs asks for (publicnode allows 50,000). */
export const LOG_CHUNK_BLOCKS = 50_000
/** About 7 days of Starknet blocks. */
export const STARKNET_LOOKBACK_BLOCKS = 200_000
/** A burn Circle has not minted after this long is no longer shown as on its way. */
export const BRIDGING_MAX_AGE_SECONDS = 24 * 60 * 60

export interface BaseTransfer {
  hash: string
  block: number
  /** Unix seconds, when the node returns it with the log. */
  time?: number
  from: string
  to: string
  amount: bigint
}

export interface BridgeBurn {
  /** The Starknet transaction that burned the USDC. */
  hash: string
  block: number
  time?: number
  /** The Base wallet it mints to. */
  recipient: string
  /** USDC burned on Starknet, in base units. */
  amount: bigint
  maxFee: bigint
}

export interface BridgingTransfer extends BridgeBurn {
  /** Circle's view: waiting for the attestation, or attested and waiting for the mint on Base. */
  stage: "attesting" | "minting"
}

type Fetch = typeof fetch

const topicAddress = (a: string) => "0x" + BigInt(a).toString(16).padStart(64, "0")
const topicToAddress = (t: string) => "0x" + t.slice(-40).toLowerCase()
const hexBlock = (n: number) => "0x" + n.toString(16)

async function post(send: Fetch, url: string, method: string, params: unknown[], timeoutMs = 15_000): Promise<unknown> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctl.signal,
    })
    if (!res.ok) throw new Error(method + ": HTTP " + res.status)
    const json = (await res.json()) as { result?: unknown; error?: { message?: string } }
    if (json.error) throw new Error(method + ": " + (json.error.message ?? "error"))
    return json.result
  } finally {
    clearTimeout(timer)
  }
}

interface RawLog {
  topics: string[]
  data: string
  blockNumber: string
  blockTimestamp?: string
  transactionHash: string
}

/** A USDC Transfer log as a transfer; undefined for anything else. */
export function parseTransferLog(log: RawLog): BaseTransfer | undefined {
  if (!log.topics || log.topics.length < 3 || log.topics[0].toLowerCase() !== TRANSFER_TOPIC) return undefined
  return {
    hash: log.transactionHash,
    block: Number(BigInt(log.blockNumber)),
    time: log.blockTimestamp !== undefined ? Number(BigInt(log.blockTimestamp)) : undefined,
    from: topicToAddress(log.topics[1]),
    to: topicToAddress(log.topics[2]),
    amount: BigInt(log.data === "0x" ? 0 : log.data),
  }
}

/**
 * USDC Transfer logs on Base matching topics, over the last lookback blocks, read in chunks of at
 * most chunk blocks. A chunk a node declines (range too large, too many results, rate limit) is
 * tried on the next node, then split in half down to minChunk; a chunk no node serves is skipped
 * and counted in missed. Never throws.
 */
export async function readBaseTransfers(
  topics: (string | readonly string[] | null)[],
  opts: { rpcs?: readonly string[]; lookback?: number; chunk?: number; minChunk?: number; send?: Fetch } = {}
): Promise<{ transfers: BaseTransfer[]; missed: number; latest?: number }> {
  const rpcs = opts.rpcs ?? BASE_LOG_RPCS
  const send = opts.send ?? fetch
  const chunk = opts.chunk ?? LOG_CHUNK_BLOCKS
  const minChunk = opts.minChunk ?? 2_000
  let latest: number | undefined
  for (const url of rpcs) {
    try {
      latest = Number(BigInt((await post(send, url, "eth_blockNumber", [])) as string))
      break
    } catch {
      /* next node */
    }
  }
  if (latest === undefined) return { transfers: [], missed: 1 }
  const start = Math.max(0, latest - (opts.lookback ?? BASE_LOOKBACK_BLOCKS))
  const out: BaseTransfer[] = []
  let missed = 0
  const readRange = async (from: number, to: number): Promise<void> => {
    for (const url of rpcs) {
      try {
        const logs = (await post(send, url, "eth_getLogs", [
          { address: BASE_USDC, topics, fromBlock: hexBlock(from), toBlock: hexBlock(to) },
        ])) as RawLog[]
        for (const l of logs ?? []) {
          const t = parseTransferLog(l)
          if (t) out.push(t)
        }
        return
      } catch {
        /* next node */
      }
    }
    if (to - from + 1 > minChunk) {
      const mid = Math.floor((from + to) / 2)
      await readRange(from, mid)
      await readRange(mid + 1, to)
    } else missed++
  }
  const ranges: [number, number][] = []
  for (let from = start; from <= latest; from += chunk) ranges.push([from, Math.min(latest, from + chunk - 1)])
  for (let i = ranges.length - 1; i >= 0; i -= 3) {
    await Promise.all(ranges.slice(Math.max(0, i - 2), i + 1).map(([a, b]) => readRange(a, b)))
  }
  const seen = new Set<string>()
  const transfers = out
    .filter((t) => {
      const k = [t.hash, t.block, t.from, t.to, t.amount].join(":")
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
    .sort((a, b) => b.block - a.block)
  return { transfers, missed, latest }
}

/** Fills in the time of transfers whose node did not return it, from their blocks (a few only). */
async function fillTimes(transfers: BaseTransfer[], send: Fetch, max = 8): Promise<void> {
  const missing = transfers.filter((t) => t.time === undefined).slice(0, max)
  await Promise.all(
    missing.map(async (t) => {
      for (const url of BASE_LOG_RPCS) {
        try {
          const b = (await post(send, url, "eth_getBlockByNumber", [hexBlock(t.block), false])) as {
            timestamp?: string
          } | null
          if (b?.timestamp) {
            t.time = Number(BigInt(b.timestamp))
            return
          }
        } catch {
          /* next node */
        }
      }
    })
  )
}

const BURN_INITIATED = hash.getSelectorFromName("BurnInitiated")
const DEPOSIT_FOR_BURN = BigInt(hash.getSelectorFromName("DepositForBurn"))

interface StarknetEvent {
  transaction_hash: string
  block_number?: number
  data: string[]
}

/** The Privacy Bridge's burns on Starknet that mint to one of wallets on Base, newest first. */
export async function readBridgeBurns(
  wallets: readonly string[],
  opts: { rpc?: string; lookback?: number; send?: Fetch } = {}
): Promise<BridgeBurn[]> {
  const send = opts.send ?? fetch
  const rpc = opts.rpc ?? PUBLIC_RPC.SN_MAIN
  const wanted = new Set(wallets.map((w) => BigInt(w)))
  if (!wanted.size) return []
  const adapter = protocolById("SN_MAIN", "bridge-out").adapter
  const base = BigInt(cctpChain("base").domain)
  const latest = Number((await post(send, rpc, "starknet_blockNumber", [])) as number)
  const events: StarknetEvent[] = []
  let token: string | undefined
  for (let page = 0; page < 20; page++) {
    const r = (await post(send, rpc, "starknet_getEvents", [
      {
        address: "0x" + adapter.toString(16),
        keys: [[BURN_INITIATED]],
        from_block: { block_number: Math.max(0, latest - (opts.lookback ?? STARKNET_LOOKBACK_BLOCKS)) },
        to_block: "latest",
        chunk_size: 200,
        ...(token ? { continuation_token: token } : {}),
      },
    ])) as { events: StarknetEvent[]; continuation_token?: string }
    events.push(...r.events)
    token = r.continuation_token
    if (!token) break
  }
  // BurnInitiated { mint_recipient: u256, amount: u256 }: keep the wallets' recipients.
  const mine = events.filter((e) => wanted.has(BigInt(e.data[0] ?? 0) + (BigInt(e.data[1] ?? 0) << 128n)))
  const burns = await Promise.all(
    [...new Map(mine.map((e) => [e.transaction_hash, e])).values()].map(async (e): Promise<BridgeBurn | undefined> => {
      try {
        const receipt = (await post(send, rpc, "starknet_getTransactionReceipt", [e.transaction_hash])) as {
          events: { keys: string[]; data: string[] }[]
        }
        const burn = receipt.events.find((x) => x.keys.length >= 4 && BigInt(x.keys[0]) === DEPOSIT_FOR_BURN)
        if (!burn) return undefined
        // DepositForBurn data: [amount: u256, mint_recipient: u256, destination_domain,
        // destination_token_messenger: u256, destination_caller: u256, max_fee: u256, ...].
        const d = burn.data.map((x) => BigInt(x))
        if (d[4] !== base) return undefined
        const recipient = d[2] + (d[3] << 128n)
        if (!wanted.has(recipient)) return undefined
        let time: number | undefined
        if (e.block_number !== undefined) {
          try {
            const b = (await post(send, rpc, "starknet_getBlockWithTxHashes", [{ block_number: e.block_number }])) as {
              timestamp?: number
            }
            time = b.timestamp
          } catch {
            /* time stays unknown */
          }
        }
        return {
          hash: e.transaction_hash,
          block: e.block_number ?? 0,
          time,
          recipient: "0x" + recipient.toString(16).padStart(40, "0"),
          amount: d[0] + (d[1] << 128n),
          maxFee: (d[9] ?? 0n) + ((d[10] ?? 0n) << 128n),
        }
      } catch {
        return undefined
      }
    })
  )
  return burns.filter((b): b is BridgeBurn => b !== undefined).sort((a, b) => b.block - a.block)
}

export interface IrisStatus {
  /** Circle minted it on the destination chain. */
  minted: boolean
  attested: boolean
}

/** Circle's view of a Starknet burn; undefined when Iris can't be read. */
export async function readIrisStatus(txHash: string, send: Fetch = fetch): Promise<IrisStatus | undefined> {
  try {
    const url = PRIVACY_BRIDGE.IRIS + "/v2/messages/" + PRIVACY_BRIDGE.STARKNET_DOMAIN + "?transactionHash=" + txHash
    const res = await send(url)
    if (res.status === 404) return { minted: false, attested: false }
    if (!res.ok) return undefined
    const json = (await res.json()) as {
      messages?: { status?: string; forwardState?: string; forwardTxHash?: string; destinationMintTxHash?: string }[]
    }
    const m = json.messages?.[0]
    if (!m) return { minted: false, attested: false }
    return {
      minted: Boolean(m.forwardTxHash || m.destinationMintTxHash) || m.forwardState === "COMPLETE",
      attested: m.status === "complete",
    }
  } catch {
    return undefined
  }
}

/**
 * The burns still on their way to Base. A burn is done when Iris says it was minted, or, when Iris
 * can't be read, when a USDC mint (a transfer from the zero address) of about the burned amount
 * reached the wallet at or after the burn. Burns older than BRIDGING_MAX_AGE_SECONDS are left out.
 */
export function pendingBridges(
  burns: readonly BridgeBurn[],
  iris: ReadonlyMap<string, IrisStatus | undefined>,
  mints: readonly BaseTransfer[],
  now: number
): BridgingTransfer[] {
  const used = new Set<BaseTransfer>()
  const out: BridgingTransfer[] = []
  for (const b of [...burns].sort((a, x) => a.block - x.block)) {
    const s = iris.get(b.hash)
    if (s?.minted) continue
    if (!s) {
      const match = mints.find(
        (m) =>
          !used.has(m) &&
          BigInt(m.from) === 0n &&
          m.to === b.recipient.toLowerCase() &&
          m.amount <= b.amount &&
          m.amount >= b.amount - b.maxFee - b.amount / 100n &&
          (b.time === undefined || m.time === undefined || m.time >= b.time - 120)
      )
      if (match) {
        used.add(match)
        continue
      }
    }
    if (b.time !== undefined && now - b.time > BRIDGING_MAX_AGE_SECONDS) continue
    out.push({ ...b, stage: s?.attested ? "minting" : "attesting" })
  }
  return out.reverse()
}

export interface WalletProgress {
  address: string
  /** USDC the wallet sent to Laso, newest first. */
  paid: BaseTransfer[]
  /** USDC minted or sent to the wallet on Base, newest first. */
  received: BaseTransfer[]
  /** Burns to this wallet still on their way from Starknet. */
  bridging: BridgingTransfer[]
  /** Some Base logs could not be read. */
  logsPartial: boolean
  /** The bridge outs could not be read. */
  bridgeUnread: boolean
}

/** The fund progress of each service wallet (lower-case address keys). */
export async function readFundProgress(
  wallets: readonly string[],
  opts: { starknetRpc?: string; send?: Fetch; now?: number } = {}
): Promise<Map<string, WalletProgress>> {
  const send = opts.send ?? fetch
  const now = opts.now ?? Math.floor(Date.now() / 1000)
  const list = wallets.map((w) => w.toLowerCase())
  const result = new Map<string, WalletProgress>(
    list.map((a) => [a, { address: a, paid: [], received: [], bridging: [], logsPartial: false, bridgeUnread: false }])
  )
  if (!list.length) return result
  const walletTopics = list.map(topicAddress)
  const payTo = topicAddress(LASO_PAY_TO)
  const [paid, received, burns] = await Promise.all([
    readBaseTransfers([TRANSFER_TOPIC, walletTopics, payTo], { send }),
    readBaseTransfers([TRANSFER_TOPIC, null, walletTopics], { send }),
    readBridgeBurns(list, { send, rpc: opts.starknetRpc }).then(
      (b) => b,
      () => undefined
    ),
  ])
  await fillTimes([...paid.transfers, ...received.transfers].slice(0, 24), send)
  const iris = new Map<string, IrisStatus | undefined>()
  if (burns) await Promise.all(burns.map(async (b) => iris.set(b.hash, await readIrisStatus(b.hash, send))))
  for (const a of list) {
    const p = result.get(a)!
    p.paid = paid.transfers.filter((t) => t.from === a && t.to === LASO_PAY_TO.toLowerCase())
    p.received = received.transfers.filter((t) => t.to === a)
    p.logsPartial = paid.missed > 0 || received.missed > 0
    p.bridgeUnread = burns === undefined
    p.bridging = burns ? pendingBridges(burns.filter((b) => b.recipient === a), iris, p.received, now) : []
  }
  return result
}

/** "just now", "5 min ago", "3 h ago", "2 days ago", or a date after a week. */
export function timeAgo(time: number, now = Math.floor(Date.now() / 1000)): string {
  const s = Math.max(0, now - time)
  if (s < 60) return "just now"
  if (s < 3600) return Math.floor(s / 60) + " min ago"
  if (s < 86400) return Math.floor(s / 3600) + " h ago"
  if (s < 7 * 86400) {
    const d = Math.floor(s / 86400)
    return d + (d === 1 ? " day ago" : " days ago")
  }
  return new Date(time * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" })
}
