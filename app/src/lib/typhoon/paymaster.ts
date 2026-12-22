// Typhoon's paymaster (paymaster/ in this repository): it sends every Typhoon transaction from its
// own account and pays its gas. The calls the vault's owner key signs (`relay`), so the owner's
// wallet never sends them and nothing on-chain ties the wallet to the agent; and the proven
// transactions (`settle`) that turn on private payments and add funds, which pay the pool's fee
// back to it out of the STRK they deposit. It refuses anything else.

import type { Call } from "starknet"

const REGISTRY_CALLS = new Set(["create_vault", "set_guardrails", "approve_purchase"])
const VAULT_CALLS = new Set(["set_name", "set_agent", "pause", "unpause", "execute", "upgrade"])

/**
 * Whether every call is one the owner key signs, so the paymaster can send it: the registry's
 * `create_vault` for a private agent and `set_guardrails`, or a vault's owner actions.
 */
export function ownerSignedOnly(calls: Call[], registry: string): boolean {
  if (calls.length === 0) return false
  const reg = BigInt(registry)
  return calls.every((c) => {
    const target = BigInt(c.contractAddress)
    if (target === reg) {
      if (!REGISTRY_CALLS.has(c.entrypoint)) return false
      // [owner_public_key, owner_address, ...]: a linked agent is created by its wallet.
      return c.entrypoint !== "create_vault" || BigInt((c.calldata as string[])[1] ?? 1) === 0n
    }
    return VAULT_CALLS.has(c.entrypoint)
  })
}

/** Sends the calls through the paymaster; the transaction hash, or an error in plain words. */
export function relay(url: string, calls: Call[]): Promise<string> {
  return post(url, "/relay", { calls })
}

/** Sends a proven transaction (`apply_actions` and its SNIP-36 proof) through the paymaster. */
export function settle(
  url: string,
  call: Call,
  proof: { data: string; proofFacts: readonly string[] }
): Promise<string> {
  const calldata = ((call.calldata ?? []) as unknown[]).map((x) =>
    typeof x === "bigint" ? `0x${x.toString(16)}` : String(x)
  )
  return post(url, "/settle", {
    call: { contractAddress: call.contractAddress, entrypoint: call.entrypoint, calldata },
    proof: proof.data,
    proofFacts: proof.proofFacts,
  })
}

async function post(url: string, path: string, body: unknown): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${url.replace(/\/$/, "")}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    })
  } catch (e) {
    throw new Error("Typhoon’s relay couldn’t be reached. Nothing was sent; try again in a moment.", { cause: e })
  }
  const reply = (await response.json().catch(() => ({}))) as { transactionHash?: string; code?: string; reason?: string }
  if (response.ok && reply.transactionHash) return reply.transactionHash
  if (reply.code === "RATE_LIMITED") throw new Error("Too many changes in a short time. Nothing was sent; try again later.")
  if (reply.code?.startsWith("TY_")) throw new Error(`${reply.code}: nothing was sent.`)
  throw new Error(`Typhoon’s relay couldn’t send it${reply.reason ? ` (${reply.reason})` : ""}. Nothing was sent.`)
}

/**
 * Proves a transaction the STRK20 pool screens (every funding: a deposit) through the paymaster:
 * it is sent unproven (`{ block_id, transaction }`, the `starknet_proveTransaction` params) to
 * `POST /prove`, and the paymaster has it proven and screened by the Starknet Foundation's prover
 * through Starkscan, with its own key, which the app never holds. A STRK20 `ProofProviderInterface`.
 */
export class PaymasterProofProvider {
  private readonly url: string
  /** Supplies the proof invocation's default details (the SDK's own provider, never called to prove). */
  private readonly defaults: { getDefaultDetails(): Promise<unknown> }
  private readonly maxWaitMs: number
  constructor(url: string, defaults: { getDefaultDetails(): Promise<unknown> }, maxWaitMs = 13 * 60_000) {
    this.url = url
    this.defaults = defaults
    this.maxWaitMs = maxWaitMs
  }

  getDefaultDetails() {
    return this.defaults.getDefaultDetails()
  }

  async prove(invocation: { sender_address: string }, blockIdentifier?: unknown) {
    const block_id =
      typeof blockIdentifier === "number" || typeof blockIdentifier === "bigint"
        ? { block_number: Number(blockIdentifier) }
        : blockIdentifier
    if (typeof block_id !== "object" || block_id === null) throw new Error("A proof needs an explicit block.")
    const base = this.url.replace(/\/$/, "")
    const body = JSON.stringify({ block_id, transaction: invocation })
    let started: { id?: string; pollAfterSeconds?: number; code?: string; reason?: string }
    for (let attempt = 0; ; attempt++) {
      let response: Response
      try {
        response = await fetch(`${base}/prove`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(60_000),
        })
      } catch (e) {
        // The paymaster gives the same request its existing job back: retrying costs nothing.
        if (attempt < 2) {
          await wait(5_000 * (attempt + 1))
          continue
        }
        throw new Error("Typhoon’s relay couldn’t be reached. Nothing was sent; try again in a moment.", { cause: e })
      }
      started = await response.json().catch(() => ({}))
      if (response.status === 202 && started.id) break
      if (response.status >= 500 && attempt < 2) {
        await wait(5_000 * (attempt + 1))
        continue
      }
      throw new Error(proveRefusal(started.code, started.reason))
    }
    const deadline = Date.now() + this.maxWaitMs
    let pause = clamp(started.pollAfterSeconds)
    for (;;) {
      if (Date.now() + pause * 1000 > deadline) throw new Error("The proof took too long. Nothing was sent; try again later.")
      await wait(pause * 1000)
      let reply: {
        status?: string
        pollAfterSeconds?: number
        result?: {
          proof: string
          proof_facts: string[]
          l2_to_l1_messages?: { from_address: string; payload: string[] }[]
          additional_data?: unknown
        }
        error?: { code?: string; reason?: string }
      }
      try {
        const response = await fetch(`${base}/prove/${encodeURIComponent(started.id!)}`, { signal: AbortSignal.timeout(30_000) })
        if (response.status === 404) throw new Error("Typhoon’s relay lost the proof. Nothing was sent; try again.")
        if (!response.ok) {
          pause = 10
          continue
        }
        reply = await response.json()
      } catch (e) {
        if (e instanceof Error && e.message.startsWith("Typhoon’s relay lost")) throw e
        pause = 10
        continue
      }
      if (reply.status === "succeeded" && reply.result) {
        const pool = BigInt(invocation.sender_address)
        const message = (reply.result.l2_to_l1_messages ?? []).find((m) => BigInt(m.from_address) === pool)
        return {
          data: reply.result.proof,
          output: message?.payload ?? [],
          proofFacts: reply.result.proof_facts,
          additionalData: reply.result.additional_data,
        }
      }
      if (reply.status === "failed") throw new Error(proveRefusal(reply.error?.code, reply.error?.reason))
      pause = clamp(reply.pollAfterSeconds)
    }
  }
}

function proveRefusal(code?: string, reason?: string): string {
  if (code === "PROVING_OFF") return "Adding funds isn’t switched on for this network yet."
  if (code === "STARKSCAN_BUDGET" || code === "RATE_LIMITED")
    return "Today’s limit for adding funds has been reached. Nothing was sent; try again tomorrow."
  if (code === "PROVER_REJECTED") return "The screening check refused this transfer. Nothing was sent."
  return `The transfer couldn’t be proven${reason ? ` (${reason})` : ""}. Nothing was sent.`
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const clamp = (s?: number) => (Number.isFinite(s) && s! > 0 ? Math.min(Math.max(s!, 2), 60) : 10)
