import { type SpendState, type TokenAmount, type TyphoonReader, decryptSpendState, stateSlotId } from "./core/index.ts"
import { type RpcProvider, hash, num } from "starknet"

/**
 * The agent's history, read from the chain alone (no indexer: the viewing key never leaves the tab).
 *
 * Every agent transaction writes one encrypted spend record to the registry (slot
 * `stateSlotId(identityKey, n)`) and emits `StateAdvanced { slot_id }` in the same transaction.
 * The record's `lastBlock` is the block the transaction was proven at, so the transaction is the
 * one, a few blocks later, whose `StateAdvanced` carries that slot id. Its receipt then says what
 * it did: a pool `Withdrawal` to a known app adapter is an app interaction, a `Withdrawal` to any
 * other address but the registry (Typhoon's fee, in every transaction) is a withdrawal, and no
 * other `Withdrawal` is a private payment.
 * Amounts are the differences between consecutive records (the running totals per token).
 */

/** What the agent did in one transaction. */
export type AgentTxKind = "private" | "wallet" | "app"

export interface AgentTx {
  /** 1-based: the agent's n-th transaction. */
  n: number
  kind: AgentTxKind
  /** Transaction hash (hex), when found on-chain. */
  hash?: string
  /** Block it landed in (or the block it was proven at, when the transaction wasn't found). */
  block: number
  /** Unix seconds, when read. */
  time?: number
  /** What it took out of the agent's private balance, per token (decimals once read). */
  out: (TokenAmount & { decimals?: number })[]
  /** For a wallet payment: who received it. */
  to?: bigint
  /** For an app interaction: the adapter it used. */
  adapter?: bigint
  /** For an app interaction: the tokens it got back into the agent's private balance. */
  back: bigint[]
  /** For a trade read from its own record (BNB Chain): what it was. */
  trade?: "buy" | "sell"
}

const STATE_ADVANCED = hash.getSelectorFromName("StateAdvanced")
const WITHDRAWAL = BigInt(hash.getSelectorFromName("Withdrawal"))
const OPEN_NOTE_CREATED = BigInt(hash.getSelectorFromName("OpenNoteCreated"))
/** How far after its proving block a transaction is looked for. */
const LANDING_BLOCKS = 300

/** Tokens and amounts this record took out, given the record before it. */
export function spentBetween(prev: SpendState | undefined, cur: SpendState): TokenAmount[] {
  // A record that starts a new window (txCount back to 1) counts from zero.
  const base = prev && cur.txCount > 1 ? prev : undefined
  const out: TokenAmount[] = []
  for (const s of cur.spent) {
    const before = base?.spent.find((p) => p.token === s.token)?.amount ?? 0n
    if (s.amount > before) out.push({ token: s.token, amount: s.amount - before })
  }
  return out
}

interface ReceiptLike {
  events: readonly { from_address: string; keys: readonly string[] }[]
}

/**
 * What a transaction's receipt says the agent did. `feeRecipients`: where Typhoon's agent fee is
 * withdrawn to (the registry): that `Withdrawal` is the fee every agent transaction pays, never the
 * agent's own withdrawal. `bridge`: a `Withdrawal` to the registry in any other token than the fee's
 * is a bridge out's reservation (the registry holds the amount for its release), so the
 * transaction is the bridge's (`Withdrawal` keys: selector, to_addr, token).
 */
export function classify(
  receipt: ReceiptLike,
  pool: bigint,
  adapters: ReadonlySet<bigint>,
  feeRecipients: ReadonlySet<bigint> = new Set(),
  bridge?: { feeToken: bigint; adapter: bigint }
): Pick<AgentTx, "kind" | "to" | "adapter" | "back"> {
  let to: bigint | undefined
  let adapter: bigint | undefined
  const back: bigint[] = []
  for (const e of receipt.events) {
    if (BigInt(e.from_address) !== pool || e.keys.length < 2) continue
    const sel = BigInt(e.keys[0])
    if (sel === WITHDRAWAL) {
      const recipient = BigInt(e.keys[1])
      if (feeRecipients.has(recipient)) {
        if (bridge && e.keys.length > 2 && BigInt(e.keys[2]) !== bridge.feeToken) adapter ??= bridge.adapter
        continue
      }
      if (adapters.has(recipient)) adapter ??= recipient
      else to ??= recipient
    } else if (sel === OPEN_NOTE_CREATED) {
      const token = BigInt(e.keys[1])
      if (!back.includes(token)) back.push(token)
    }
  }
  if (adapter !== undefined) return { kind: "app", adapter, back }
  if (to !== undefined) return { kind: "wallet", to, back: [] }
  return { kind: "private", back: [] }
}

/**
 * The agent's transactions `from` (0-based, inclusive) to `to` (exclusive), newest first.
 * `prevState` is the record at `from - 1` when the caller already has it.
 */
export async function readAgentTxs(p: {
  provider: RpcProvider
  reader: TyphoonReader
  registry: bigint
  pool: bigint
  identityKey: bigint
  adapters: ReadonlySet<bigint>
  /** Where bridge outs' reservations are recognized (mainnet): the fee token and the bridge's adapter. */
  bridge?: { feeToken: bigint; adapter: bigint }
  from: bigint
  to: bigint
}): Promise<AgentTx[]> {
  const { provider, reader, identityKey } = p
  const start = p.from > 0n ? p.from - 1n : 0n
  const indices: bigint[] = []
  for (let i = start; i < p.to; i++) indices.push(i)
  const states = await Promise.all(
    indices.map(async (i) => decryptSpendState(identityKey, i, await reader.getStateSlot(stateSlotId(identityKey, i))))
  )
  const stateAt = (i: bigint) => states[Number(i - start)]
  const todo: bigint[] = []
  for (let i = p.from; i < p.to; i++) todo.push(i)
  const rows = await Promise.all(
    todo.map(async (i): Promise<AgentTx> => {
      const cur = stateAt(i)
      const prev = i > 0n ? stateAt(i - 1n) : undefined
      const spent = spentBetween(prev, cur)
      const slot = stateSlotId(identityKey, i)
      const proven = Number(cur.lastBlock)
      const base: AgentTx = { n: Number(i) + 1, kind: "private", block: proven, out: spent, back: [] }
      try {
        const page = await provider.getEvents({
          address: num.toHex(p.registry),
          keys: [[STATE_ADVANCED]],
          from_block: { block_number: proven },
          to_block: { block_number: proven + LANDING_BLOCKS },
          chunk_size: 1000,
        })
        const hit = page.events.find((e) => e.data.length > 0 && BigInt(e.data[0]) === slot)
        if (!hit) return base
        const [receipt, block] = await Promise.all([
          provider.getTransactionReceipt(hit.transaction_hash),
          hit.block_number !== undefined ? provider.getBlock(hit.block_number) : undefined,
        ])
        return {
          ...base,
          ...classify(receipt as unknown as ReceiptLike, p.pool, p.adapters, new Set([p.registry]), p.bridge),
          hash: hit.transaction_hash,
          block: hit.block_number ?? proven,
          time: block && "timestamp" in block ? Number(block.timestamp) : undefined,
        }
      } catch {
        return base
      }
    })
  )
  return rows.reverse()
}
