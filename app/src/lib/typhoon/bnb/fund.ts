// Funding an agent on BNB Chain testnet as a STRK20 wallet funds one on Starknet: the owner's wallet
// deposits into its OWN private balance in Veil, then sends the same amount privately to the agent.
// The agent's vault never receives a public transfer and never deposits for itself.
//
//   register   once per wallet: the owner's Veil viewing key (ownerVeilKeyOf, from the connect
//              signature) goes on the pool, so the owner can hold private notes
//   deposit    the pool pulls the token from the owner's wallet into a note only the owner can spend
//              (public: the wallet and the amount, as any deposit)
//   transfer   the owner's note is spent into a note for the agent's vault (private: the sender and
//              the amount are hidden; the first one opens a channel, which publishes the vault)
//
// Right after the owner's deposit, that first transfer would show whose agent it is. So the first
// funding of an agent stops at the deposit: the money waits in the owner's own private balance
// (../held-deposit.ts), and the owner sends it whenever they like. Later fundings do both at once:
// an open channel publishes nobody.
//
// Each derive: the owner's wallet signs Veil's authorization (personal_sign), the browser proves it
// in the prover window (prove.html: the wasm prover needs a cross-origin isolated page), and
// Typhoon's paymaster settles the finished proof, so no settlement transaction comes from the
// owner's wallet. The private inputs (the viewing key, the hints) never leave the browser: the
// prover reads only public chain state, and nothing here calls the derive on the RPC node.
import { Contract, JsonRpcProvider, type JsonRpcSigner, formatUnits, getAddress } from "ethers"

import deployment from "../../bnb-testnet.json" with { type: "json" }
import type { FundStep } from "../fund"
import type { HeldStore } from "../held-deposit"
import { BNB_PAYMASTER, CHAIN_ID, POOL, RPC_URL, TOKEN_ABI, TYPHOON_PROGRAM, WBNB, ownerVeilKeyOf } from "./chain.ts"
import {
  type Eip1193,
  type OwnerDerive,
  PoolReader,
  channelKey,
  channelMarker,
  eip1193Signer,
  httpRpc,
  prepareDerive,
  publicViewingKey,
  randomFelt,
  randomNoteSalt,
  spendableBalance,
} from "./veil/index.js"
import type { Statement } from "./veil/prover/index.js"

/** The node the prover reads state proofs from (eth_getProof), as the BNB skill does. It keeps a
 *  block's state for under a minute and counts requests per second, so the pool reads and hints go
 *  to the app's node (RPC_URL). */
export const PROOF_RPC = "https://api.zan.top/bsc-testnet"

export class BnbFundError extends Error {}

// ---- The prover window ----

type ProveChain = { rpcUrl: string; deployment: { universe: string[]; extension: string[] } & Record<string, unknown> }
type ProveJob = ProveChain & { chainId: string; calldata: string; block: string; programHash: string }
type Out =
  | { type: "ready"; isolated: boolean }
  | { type: "log"; n: number; line: string }
  | { type: "done"; n: number; statement: Statement; envelope: string }
  | { type: "error"; n: number; message: string }

export interface ProverWindow {
  /** Lets the window fetch what every proof on this chain needs while the owner still signs. */
  warm(chain: ProveChain): void
  prove(job: ProveJob): Promise<{ statement: Statement; envelope: string }>
  close(): void
}

/**
 * Opens the prover window. Call it straight from the click (before any await), or the browser
 * blocks the pop-up.
 */
export function openProverWindow(base: string): ProverWindow {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("")
  const channel = new BroadcastChannel(`typhoon-prover:${id}`)
  const opened = window.open(`${base}prove.html#${id}`, `typhoon-prover-${id}`, "popup,width=440,height=360")
  const blocked = opened === null
  let n = 0
  const pending = new Map<number, { resolve: (v: { statement: Statement; envelope: string }) => void; reject: (e: Error) => void }>()
  let onReady: ((isolated: boolean) => void) | undefined
  channel.onmessage = (e: MessageEvent<Out>) => {
    const m = e.data
    if (m.type === "ready") onReady?.(m.isolated)
    else if (m.type === "done") pending.get(m.n)?.resolve({ statement: m.statement, envelope: m.envelope })
    else if (m.type === "error") pending.get(m.n)?.reject(new BnbFundError(proverError(m.message)))
    if (m.type === "done" || m.type === "error") pending.delete(m.n)
  }
  const ready = blocked
    ? Promise.reject(new BnbFundError("Allow pop-ups for Typhoon: your private proof is made in a small window."))
    : new Promise<void>((resolve, reject) => {
        const ping = setInterval(() => channel.postMessage({ type: "ping" }), 500)
        const timer = setTimeout(() => {
          clearInterval(ping)
          reject(new BnbFundError("The proof window didn’t open. Allow pop-ups for Typhoon and try again."))
        }, 30_000)
        onReady = (isolated) => {
          clearInterval(ping)
          clearTimeout(timer)
          onReady = undefined
          if (isolated) resolve()
          else reject(new BnbFundError("This browser can’t make the private proof. Use a recent Chrome, Edge, Brave, Firefox or Safari."))
        }
      })
  ready.catch(() => {})
  return {
    warm(chain) {
      ready.then(() => channel.postMessage({ type: "warm", chain }), () => {})
    },
    async prove(job) {
      await ready
      const k = ++n
      return new Promise((resolve, reject) => {
        pending.set(k, { resolve, reject })
        channel.postMessage({ type: "prove", n: k, job })
      })
    },
    close() {
      channel.postMessage({ type: "close" })
      channel.close()
      for (const p of pending.values()) p.reject(new BnbFundError("Stopped."))
      pending.clear()
    },
  }
}

function proverError(message: string): string {
  if (/memory|alloc|out of bounds/i.test(message))
    return "Your browser ran out of memory making the proof. Close other tabs and try again."
  if (/program hash/i.test(message)) return "Typhoon’s private payments were updated. Refresh the page and try again."
  if (/HINT_|INSUFFICIENT_BALANCE/.test(message)) return "Your private balance changed while preparing. Try again."
  return "The private proof couldn’t be made. Try again."
}

// ---- The flow ----

export interface FundFromWallet {
  raw: Eip1193
  signer: JsonRpcSigner
  /** The connected wallet (checksummed): it deposits and owns the private balance. */
  owner: string
  /** The connect signature's seed (`extra.seedHex`). */
  root: string
  vault: string
  /** What the agent gets. WBNB is also wrapped from the wallet's BNB when it holds too little of it. */
  token: { address: string; symbol: string; decimals: number }
  amount: bigint
  /** Remembers what is private for this agent and not sent yet. */
  held: HeldStore
  /** What the owner's private balance holds for their other agents: never sent to this one. */
  reserved: bigint
  prover: ProverWindow
  onStep: (s: FundStep) => void
  stillSelected: () => boolean
}

const provider = new JsonRpcProvider(RPC_URL, 97, { staticNetwork: true, batchMaxCount: 20, cacheTimeout: -1 })
// Gas the wallet keeps when part of the amount is wrapped from BNB.
export const GAS_RESERVE = 5_000_000_000_000_000n // 0.005 BNB

/** Whether this wallet has sent to the agent privately before. The first private transfer opens a
 *  channel, which publishes the agent's vault (never the sender); later ones publish nobody. */
async function channelOpen(reader: PoolReader, owner: bigint, k: bigint, vault: bigint): Promise<boolean> {
  const vaultKey = await reader.viewingPublicKey(vault)
  const [open] = await reader.channelMarkers([channelMarker(owner, vault, channelKey(owner, k, vault, vaultKey), vaultKey)])
  return open
}

/**
 * Brings `amount` of the token from the owner's wallet to the agent's private balance. `sent` is what reached
 * the agent: 0 the first time, when the amount is only deposited and waits in the owner's own private
 * balance (`held`) until this is called again.
 */
export async function fundFromWallet(p: FundFromWallet): Promise<{ hash: string; sent: bigint }> {
  const rpc = httpRpc(RPC_URL)
  const owner = getAddress(p.owner)
  const vault = getAddress(p.vault)
  const k = ownerVeilKeyOf(p.root)
  const { symbol, decimals } = p.token
  const asset = BigInt(p.token.address)
  const check = () => {
    if (!p.stillSelected()) throw new BnbFundError("The agent or wallet changed. Nothing more was sent.")
  }
  p.onStep({ step: "preparing" })
  p.prover.warm(proveChain(vault))
  const key = await (await PoolReader.at(rpc, POOL)).viewingPublicKey(BigInt(owner))
  if (key !== 0n && key !== publicViewingKey(k))
    throw new BnbFundError(
      "This wallet already uses another private key on Veil, so Typhoon can’t use its private balance. Add funds from another wallet."
    )
  if (key === 0n) {
    await settle(p, rpc, {
      name: "register_viewing_key",
      params: { user: BigInt(owner), pvk: k, auditR: randomFelt(), selfChannelR: randomFelt(), outgoingSalt: randomFelt() },
    })
    check()
  }

  // What is already private is used before the wallet is asked for more: this agent's deposit, or what
  // the owner kept. What waits for their other agents stays theirs.
  const waiting = p.held.read()
  if (waiting) await caughtUp(waiting.block)
  const reader = await PoolReader.at(rpc, POOL)
  const balance = await spendableBalance(reader, BigInt(owner), k, asset)
  const spare = balance > p.reserved ? balance - p.reserved : 0n
  const need = p.amount > spare ? p.amount - spare : 0n
  if (waiting && need > 0n) {
    // It was sent from another browser, or a transfer landed after its result couldn't be read.
    p.held.write(spare > 0n ? { ...waiting, amount: spare } : undefined)
    throw new BnbFundError(
      spare > 0n
        ? `Only ${formatUnits(spare, decimals)} ${symbol} of this deposit is still in your private balance. Enter that amount or less.`
        : "This deposit already left your private balance. Check the agent’s balance before adding more."
    )
  }
  if (need > 0n) {
    // One that can't be read counts as closed: then the two are never made together.
    const open = await channelOpen(reader, BigInt(owner), k, BigInt(vault)).catch(() => false)
    const token = new Contract(p.token.address, TOKEN_ABI, p.signer)
    const have = BigInt(await token.balanceOf(owner))
    if (have < need) {
      if (asset !== BigInt(WBNB)) throw new BnbFundError(`Your wallet doesn’t have enough ${symbol} for this amount.`)
      const native = await provider.getBalance(owner)
      if (native < need - have + GAS_RESERVE) throw new BnbFundError("Your wallet doesn’t have enough BNB for this amount and the network fee.")
      p.onStep({ step: "wallet-send" })
      await mined(await token.deposit({ value: need - have }))
      check()
    }
    if (BigInt(await token.allowance(owner, POOL)) < need) {
      p.onStep({ step: "wallet-send" })
      await mined(await token.approve(POOL, need))
      check()
    }
    const deposit = await settle(p, rpc, {
      name: "deposit",
      params: { owner: BigInt(owner), pvk: k, token: asset, amount: need, noteSalt: randomNoteSalt(), subchannelSalt: randomFelt() },
    })
    p.held.write({ amount: p.amount, decimals, block: deposit.block })
    check()
    if (!open) {
      p.onStep({ step: "done", hash: deposit.hash })
      return { hash: deposit.hash, sent: 0n }
    }
  } else if (!waiting) p.held.write({ amount: p.amount, decimals, block: Number(reader.block) })

  const transfer: OwnerDerive = {
    name: "private_transfer",
    params: {
      sender: BigInt(owner),
      recipient: BigInt(vault),
      pvk: k,
      token: asset,
      amount: p.amount,
      r: randomFelt(),
      outgoingSalt: randomFelt(),
      subchannelSalt: randomFelt(),
      recipientNoteSalt: randomNoteSalt(),
      changeNoteSalt: randomNoteSalt(),
    },
  }
  let hash: string
  try {
    hash = (await settle(p, rpc, transfer)).hash
  } catch (e) {
    // The money is in the owner's own private balance, and the page offers to send it.
    if (e instanceof BnbFundError && /changed|Stopped/.test(e.message)) throw e
    const code = (e as { code?: unknown; info?: { error?: { code?: unknown } } })?.code
    const cancelled = code === 4001 || code === "ACTION_REJECTED" || (e as { info?: { error?: { code?: unknown } } })?.info?.error?.code === 4001
    const reason = cancelled
      ? "You cancelled the private transfer in your wallet."
      : e instanceof BnbFundError
        ? e.message
        : "The private transfer didn’t go through."
    throw new BnbFundError(`${reason} Your ${symbol} is safe in your own private balance: send it whenever you’re ready.`)
  }
  // What a smaller transfer left stays in the owner's private balance, used first next time.
  p.held.write(undefined)
  p.onStep({ step: "done", hash })
  return { hash, sent: p.amount }
}

async function mined(tx: { hash: string }): Promise<void> {
  const receipt = await provider.waitForTransaction(tx.hash, 1, 180_000)
  if (!receipt || receipt.status !== 1) throw new BnbFundError("Your wallet’s transaction didn’t go through. Nothing was made private.")
  await caughtUp(receipt.blockNumber)
}

/** Waits until both nodes are past `block`, so the next derive reads and proves the state after it. */
async function caughtUp(block: number): Promise<void> {
  for (const rpc of [httpRpc(RPC_URL), httpRpc(PROOF_RPC)])
    for (let i = 0; i < 60; i++) {
      if (Number(BigInt(String(await rpc.request("eth_blockNumber", [])))) > block) break
      await new Promise((r) => setTimeout(r, 1000))
    }
}

const RELAY_ACTION = {
  register_viewing_key: "owner_register_viewing_key",
  deposit: "owner_deposit",
  private_transfer: "owner_private_transfer",
} as const

/** Where the owner's derives are proved. Typhoon's pool proves under its compute program: the Veil
 *  universe, then the registry, its prices and a vault (every vault runs the same code), as the BNB skill's
 *  prover manifest. */
const proveChain = (vault: string): ProveChain => ({
  rpcUrl: PROOF_RPC,
  deployment: {
    chain_id: Number(CHAIN_ID),
    pool: POOL.toLowerCase(),
    universe: deployment.universe,
    extension: [deployment.registryTyphoon, deployment.marketsTyphoon, vault.toLowerCase()],
    layout: "compute",
  },
})

/** The block to prove a derive at, prepared at `block` `ms` ago. The proof node keeps a block's state
 *  for under a minute, and the pool takes a proof for 256 blocks (under two), so an owner who took
 *  their time to sign gets a new one: the signature names no block. */
async function proofBlock(block: bigint, ms: number): Promise<bigint> {
  if (ms < 5000) return block
  const head = await httpRpc(PROOF_RPC).request("eth_blockNumber", []).then((x) => BigInt(String(x)), () => 0n)
  // two blocks back: the node's servers aren't all at the head at once
  return head - 2n > block ? head - 2n : block
}

/** Signs, proves and settles one of the owner's derives, in a transaction of its own. */
async function settle(p: FundFromWallet, rpc: ReturnType<typeof httpRpc>, d: OwnerDerive): Promise<{ hash: string; block: number }> {
  p.onStep({ step: "wallet-sign" })
  const start = Date.now()
  const prepared = await prepareDerive({ ...d, rpc, pool: POOL, chainId: CHAIN_ID, signer: eip1193Signer(p.raw, p.owner) })
  if (!p.stillSelected()) throw new BnbFundError("The agent or wallet changed. Nothing more was sent.")
  p.onStep({ step: "proving" })
  const { statement, envelope } = await p.prover.prove({
    ...proveChain(p.vault),
    chainId: CHAIN_ID.toString(),
    calldata: prepared.calldata,
    block: (await proofBlock(prepared.block, Date.now() - start)).toString(),
    programHash: TYPHOON_PROGRAM,
  })
  p.onStep({ step: "finishing" })
  const hash = await relay({ chain_id: statement.chain_id, pool: statement.pool, facts: statement.facts, payload: statement.payload, envelope }, RELAY_ACTION[d.name])
  const receipt = await provider.waitForTransaction(hash, 1, 180_000)
  if (!receipt || receipt.status !== 1) throw new BnbFundError("The network didn’t accept the private transaction. Try again.")
  await caughtUp(receipt.blockNumber)
  return { hash, block: receipt.blockNumber }
}

async function relay(statement: Record<string, unknown>, action: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BNB_PAYMASTER}/bnb/settle`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ statement, action }),
    })
    const out = (await res.json().catch(() => ({}))) as { transactionHash?: string; error?: string }
    if (res.ok && out.transactionHash) return out.transactionHash
    if (out.error === "RELAY_BUSY" && attempt < 40) {
      await new Promise((r) => setTimeout(r, 3000))
      continue
    }
    if (res.status === 429) throw new BnbFundError("Typhoon is busy right now. Try again in a few minutes.")
    if (out.error === "PROOF_AGE") throw new BnbFundError("The proof took too long and expired. Try again; nothing was lost.")
    throw new BnbFundError("Typhoon couldn’t settle the private transaction. Nothing was lost; try again.")
  }
}
