// Funding an agent the first time takes two wallet requests (./fund.ts `depositToAgent`): a deposit
// into the wallet's own private balance, then the private transfer to the agent. What is deposited
// and not sent yet is remembered in this browser, per chain, wallet, agent and token, so the owner
// can send it whenever they like and nothing is ever deposited twice.
import { formatUnits } from "../units.ts"

export interface HeldDeposit {
  /** What was deposited for this agent (a fee the wallet took out of it isn't known here). */
  amount: bigint
  /** The token's decimals, so the amount can be shown again without asking the token. */
  decimals: number
  /** The block it was in by then: a transfer can spend it some blocks later. */
  block: number
  /** The last wallet request, until its result is known: what it deposits, what it sends the agent. */
  pending?: { hash: string; deposit: bigint; sent: bigint }
}

export interface HeldStore {
  read(): HeldDeposit | undefined
  /** `undefined` forgets it: sent, or kept by the owner in the wallet's own balance. */
  write(held: HeldDeposit | undefined): void
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">

const PREFIX = "typhoon.held."
const hex = (x: bigint) => "0x" + x.toString(16)
// Stands in for storage the browser blocks: the deposit can then still be sent from this tab.
const tab = new Map<string, string>()

export function heldDeposits(
  store: () => Store,
  key: { chain: string; owner: bigint; vault: bigint; token: bigint }
): HeldStore {
  const name = PREFIX + [key.chain, hex(key.owner), hex(key.vault), hex(key.token)].join(".")
  const load = () => {
    try {
      return store().getItem(name)
    } catch {
      return tab.get(name) ?? null
    }
  }
  return {
    read() {
      try {
        const saved = JSON.parse(load() ?? "null")
        if (!saved) return undefined
        const held: HeldDeposit = {
          amount: BigInt(saved.amount),
          decimals: Number(saved.decimals),
          block: Number(saved.block),
        }
        if (!Number.isSafeInteger(held.block) || !Number.isSafeInteger(held.decimals)) return undefined
        if (saved.pending)
          held.pending = {
            hash: String(saved.pending.hash),
            deposit: BigInt(saved.pending.deposit),
            sent: BigInt(saved.pending.sent),
          }
        return held
      } catch {
        return undefined
      }
    },
    write(held) {
      const text = held && JSON.stringify(held, (_, v) => (typeof v === "bigint" ? hex(v) : v))
      try {
        if (text === undefined) store().removeItem(name)
        else store().setItem(name, text)
      } catch {
        if (text === undefined) tab.delete(name)
        else tab.set(name, text)
      }
    },
  }
}

/** What waits for this agent, in tokens ("12.5"), the last request included while its result isn't known. */
export function waitingAmount(held: HeldDeposit | undefined): string | undefined {
  const amount = held ? held.amount + (held.pending?.deposit ?? 0n) : 0n
  return held && amount > 0n ? formatUnits(amount, held.decimals) : undefined
}
