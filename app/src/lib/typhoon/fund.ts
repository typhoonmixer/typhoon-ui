// Funding an agent from the app: the owner's public tokens go into the vault's private balance,
// with no code for the owner to run, and no gas account: Typhoon's paymaster sends every
// transaction. The same steps as the e2e test's owner shield (e2e/sepolia/run.ts, "shield"), in
// the browser:
//   1. one wallet transaction: the tokens to the vault, and the vault approving the pool for them
//      (ownerCalls.vaultExecute, signed with the vault's owner key). When the vault's private STRK
//      runs low, STRK for the fees rides along (`feeTopUp`): every agent move, and every owner
//      transaction the paymaster sends, pays Typhoon's fee out of it.
//   2. wait until that transaction is 10 blocks old: the proof reads the vault as of latest - 10
//   3. the owner key's approval of the deposit (TyphoonOwnerSigner, in the browser: no wallet
//      prompt), which the proof checks; registering the vault in the pool rides in the same proof
//      when it isn't yet
//   4. a deposit is always screened by the pool, so the proof is made remotely: by default the
//      transaction goes unproven to Typhoon's paymaster (`POST /prove`), which has it proven and
//      screened by the Starknet Foundation's prover through Starkscan with its own key; or by
//      the app's own proving service when VITE_PROVER_URL names one (the JSON-RPC
//      `starknet_proveTransaction` StarkWare's service answers). Typhoon's paymaster sends it
//      (paymaster.ts `settle`): it pays the gas and the pool's fee; the proof pays Typhoon's fee
//      to the treasury out of the STRK it deposits (or the vault's private STRK).
// `registerVault` turns on private payments (the vault's viewing key in the pool) with only the
// STRK for the fees as its deposit, so the vault can receive private transfers before it's ever
// funded. Creating an agent runs it straight after the vault is made (store.tsx `createVault`).
// The vault's owner key (`ownerKeyFromSeed`) comes from the connect signature and never leaves
// the browser; the wallet only sends tokens.
// Imports are relative with extensions so `node` can run this file as is (test/fund-sepolia.ts).

import {
  createPrivateTransfers,
  ProvingServiceProofProvider,
} from "@starkware-libs/starknet-privacy-sdk"
import { PrivacyPoolABI } from "@starkware-libs/starknet-privacy-sdk/abi"
import { ContractDiscoveryProvider } from "@starkware-libs/starknet-privacy-sdk/testing"
import {
  STRK_TOKEN,
  TyphoonOwnerSigner,
  confirmTransaction,
  getAgentFee,
  ownerCalls,
  type AgentFee,
} from "./core/index.ts"
import { PaymasterProofProvider, settle } from "./paymaster.ts"
import {
  Contract,
  RpcProvider,
  num,
  shortString,
  type Call,
} from "starknet"

export type FundStep =
  | { step: "preparing" }
  /** The app asks the wallet for the signature its keys come from (once per tab). */
  | { step: "wallet-keys" }
  | { step: "wallet-send" }
  /** Creating an agent: the wallet pays Typhoon's fee for it (`amount`, in STRK, as shown). */
  | { step: "wallet-fee"; amount: string }
  | { step: "sending" }
  | { step: "settling-in"; blocksLeft: number }
  | { step: "wallet-sign" }
  | { step: "proving" }
  | { step: "finishing" }
  | { step: "done"; hash: string }

/** The wallet only sends tokens: every owner approval is signed with the owner key. */
export interface OwnerWallet {
  address: string
  execute(calls: Call[]): Promise<{ transaction_hash: string }>
}

/** What every proof the owner signs for the vault needs (a deposit, or registration alone). */
export interface VaultProofParams {
  provider: RpcProvider
  /** The node `provider` talks to: the pool is read through it at the proving block. */
  rpcUrl: string
  wallet: OwnerWallet
  /** The vault's owner key (secret, from the connect signature): signs the owner's approvals. */
  ownerPrivateKey: bigint
  chainId: string
  pool: bigint
  /** The registry: Typhoon's fee per agent move. */
  registry: bigint
  vault: bigint
  viewingKey: bigint
  /** A proving service (VITE_PROVER_URL); empty: the paymaster proves it (`POST /prove`). */
  proverUrl: string
  /** Typhoon's paymaster (VITE_PAYMASTER_URL): sends the proven transaction. */
  paymasterUrl: string
  onStep?: (s: FundStep) => void
  /** Poll interval while waiting for blocks, ms. */
  pollMs?: number
}

export interface FundParams extends VaultProofParams {
  /** The pool already holds the vault's viewing key (else registering rides in the same proof). */
  registered: boolean
  token: bigint
  amount: bigint
}

/** Agent moves whose fees a vault low on STRK gets with a funding. */
export const FEE_MOVES = 4n
const STRK = BigInt(STRK_TOKEN)
const ONE_STRK = 10n ** 18n
const U128 = (1n << 128n) - 1n
const h = (x: bigint) => num.toHex(x)
const u256 = (x: bigint) => [h(x & U128), h(x >> 128n)]

/** A plain-words failure the page shows as is. */
export class FundError extends Error {
  name = "FundError"
}

/** Turning on private payments stopped after the wallet's part (if any): `cancelled` by the owner or not. */
export class RegisterError extends FundError {
  readonly cancelled: boolean
  constructor(message: string, cancelled: boolean) {
    super(message)
    this.cancelled = cancelled
  }
}

export async function tokenBalance(
  provider: RpcProvider,
  token: bigint,
  owner: bigint
): Promise<bigint> {
  const r = await provider.callContract({
    contractAddress: h(token),
    entrypoint: "balance_of",
    calldata: [h(owner)],
  })
  return BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n)
}

/**
 * STRK to deposit privately with an owner transaction, besides what the owner adds: none while
 * the vault holds this transaction's fee and one agent move's (Typhoon's; the paymaster pays the
 * pool's); else enough for this transaction and `FEE_MOVES` moves, in whole STRK. `held`: the
 * vault's private STRK plus any STRK this transaction deposits anyway.
 */
export function feeTopUp(held: bigint, agentFee: bigint): bigint {
  if (held >= 2n * agentFee) return 0n
  const short = agentFee + FEE_MOVES * agentFee - held
  return ((short + ONE_STRK - 1n) / ONE_STRK) * ONE_STRK
}

/**
 * The calls of the one wallet transaction (step 1): each token to the vault, and the vault
 * approving the pool for them (one owner-signed `execute`).
 */
export function fundCalls(p: {
  /** Token and amount, at most one entry per token. */
  deposits: { token: bigint; amount: bigint }[]
  vault: bigint
  pool: bigint
  chainId: string
  ownerPrivateKey: bigint
  /** The vault's `get_owner_nonce`. */
  ownerNonce: bigint
}): Call[] {
  return [
    ...p.deposits.map((d) => ({
      contractAddress: h(d.token),
      entrypoint: "transfer",
      calldata: [h(p.vault), ...u256(d.amount)],
    })),
    ownerCalls.vaultExecute({
      chainId: p.chainId,
      ownerPrivateKey: p.ownerPrivateKey,
      vault: p.vault,
      nonce: p.ownerNonce,
      calls: p.deposits.map((d) => ({
        contractAddress: h(d.token),
        entrypoint: "approve",
        calldata: [h(p.pool), ...u256(d.amount)],
      })),
    }),
  ]
}

/** The calls of the wallet transaction that creates an agent: the registry's `create_vault`. */
export function createAgentCalls(p: {
  registry: bigint
  chainId: string
  ownerPrivateKey: bigint
  viewingPublicKey: bigint
  agentPublicKey: bigint
  /** The agent's name: encrypted with the owner key and saved in the vault. */
  name: string
  /** The owner's wallet, for a linked agent (it must send this transaction); absent = private. */
  ownerAddress?: bigint
}): Call[] {
  return [
    ownerCalls.createVault({
      name: p.name,
      ownerAddress: p.ownerAddress,
      chainId: p.chainId,
      ownerPrivateKey: p.ownerPrivateKey,
      registry: p.registry,
      viewingPublicKey: p.viewingPublicKey,
      agentPublicKey: p.agentPublicKey,
    }),
  ]
}

export async function allowance(
  provider: RpcProvider,
  token: bigint,
  owner: bigint,
  spender: bigint
): Promise<bigint> {
  const r = await provider.callContract({
    contractAddress: h(token),
    entrypoint: "allowance",
    calldata: [h(owner), h(spender)],
  })
  return BigInt(r[0]) + (BigInt(r[1] ?? 0) << 128n)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** The vault's `get_owner_nonce`: what its owner key's next vault action signs. */
export async function ownerNonce(provider: RpcProvider, vault: bigint): Promise<bigint> {
  const r = await provider.callContract({
    contractAddress: h(vault),
    entrypoint: "get_owner_nonce",
    calldata: [],
  })
  return BigInt(r[0])
}

/** Whether the vault already holds `amount` of `token` publicly, approved for the pool. */
async function parked(p: VaultProofParams, token: bigint, amount: bigint): Promise<boolean> {
  const [balance, approved] = await Promise.all([
    tokenBalance(p.provider, token, p.vault),
    allowance(p.provider, token, p.vault, p.pool),
  ])
  return balance >= amount && approved >= amount
}

/** The vault's private STRK (its unspent STRK notes). */
async function privateStrk(p: VaultProofParams): Promise<bigint> {
  const balances = await privateBalances(p)
  return balances.find((b) => b.token === STRK)?.amount ?? 0n
}

/**
 * Step 1, and the wait of step 2: sends the deposits to the vault in one wallet transaction,
 * unless an earlier attempt that stopped after it left them there (then nothing is sent twice),
 * and returns the block the proof may read from.
 */
async function sendDeposits(
  p: VaultProofParams,
  deposits: { token: bigint; amount: bigint }[],
  step: (s: FundStep) => void,
  insufficient: string
): Promise<number | undefined> {
  const resume = (await Promise.all(deposits.map((d) => parked(p, d.token, d.amount)))).every(Boolean)
  if (resume) return undefined
  const owner = BigInt(p.wallet.address)
  for (const d of deposits) {
    if ((await tokenBalance(p.provider, d.token, owner)) < d.amount) throw new FundError(insufficient)
  }
  const calls = fundCalls({
    deposits,
    vault: p.vault,
    pool: p.pool,
    chainId: p.chainId,
    ownerPrivateKey: p.ownerPrivateKey,
    ownerNonce: await ownerNonce(p.provider, p.vault),
  })
  step({ step: "wallet-send" })
  const { transaction_hash } = await p.wallet.execute(calls)
  step({ step: "sending" })
  const receipt = await confirmTransaction(p.provider, transaction_hash)
  return Number((receipt as unknown as { block_number: number }).block_number)
}

/** Waits until `from` is 10 blocks old (the proof reads latest - 10); returns the proving block. */
async function provingBlockAfter(
  p: VaultProofParams,
  from: number | undefined,
  step: (s: FundStep) => void
): Promise<number> {
  if (from !== undefined) {
    for (;;) {
      const left = from + 10 - (await p.provider.getBlockNumber())
      if (left <= 0) break
      step({ step: "settling-in", blocksLeft: left })
      await sleep(p.pollMs ?? 4000)
    }
  }
  return (await p.provider.getBlockNumber()) - 10
}

export async function fundVault(p: FundParams): Promise<string> {
  const step = p.onStep ?? (() => {})
  step({ step: "preparing" })
  const [fee, held] = await Promise.all([
    getAgentFee(p.provider, p.registry),
    p.registered ? privateStrk(p) : Promise.resolve(0n),
  ])
  const isStrk = p.token === STRK
  const topUp = feeTopUp(held + (isStrk ? p.amount : 0n), fee.amount)
  const deposits = isStrk
    ? [{ token: STRK, amount: p.amount + topUp }]
    : [{ token: p.token, amount: p.amount }, ...(topUp > 0n ? [{ token: STRK, amount: topUp }] : [])]
  const sentAt = await sendDeposits(
    p,
    deposits,
    step,
    topUp > 0n
      ? `Your wallet doesn’t hold enough for this and about ${formatWhole(topUp)} STRK for the agent’s fees.`
      : "Your wallet doesn’t hold that much of this token."
  )
  try {
    const block = await provingBlockAfter(p, sentAt, step)
    return await proveAndSettle(p, block, fee, step, deposits, !p.registered)
  } catch (e) {
    if (e instanceof FundError) throw e
    // The tokens left the wallet; only making them private failed. Say so, in plain words.
    throw new FundError(
      "Your tokens reached the agent’s vault, but making them usable failed. Add the same amount again in a few minutes to finish (they won’t be sent twice)."
    )
  }
}

const formatWhole = (strk: bigint) => (strk / ONE_STRK).toString()

/**
 * Turns on private payments for the vault: the owner-signed registration of its viewing key in the
 * pool (STRK20 `SetViewingKey`, and the vault's channel to itself), with the STRK for the fees as
 * its only deposit (one wallet transaction sends it; none when an earlier attempt left it in the
 * vault); Typhoon's fee comes out of it. After it, anyone can send the vault a private transfer.
 * `readyFrom`: the block the vault was created in, when it was just created. The proof reads the
 * pool and the vault as of 10 blocks behind the tip, so it waits until the vault is that old.
 */
export async function registerVault(
  p: VaultProofParams & { readyFrom?: number }
): Promise<string> {
  const step = p.onStep ?? (() => {})
  step({ step: "preparing" })
  const fee = await getAgentFee(p.provider, p.registry)
  const topUp = feeTopUp(0n, fee.amount)
  const deposits = topUp > 0n ? [{ token: STRK, amount: topUp }] : []
  let sentAt: number | undefined
  try {
    sentAt = deposits.length
      ? await sendDeposits(p, deposits, step, `Your wallet needs about ${formatWhole(topUp)} STRK for the agent’s fees.`)
      : undefined
  } catch (e) {
    throw registerFailure(e)
  }
  const from = sentAt === undefined ? p.readyFrom : Math.max(sentAt, p.readyFrom ?? 0)
  try {
    const block = await provingBlockAfter(p, from, step)
    return await proveAndSettle(p, block, fee, step, deposits, true)
  } catch (e) {
    throw registerFailure(e)
  }
}

function registerFailure(e: unknown): FundError {
  if (e instanceof FundError && !(e instanceof RegisterError) && e.message.startsWith("Your wallet"))
    return new RegisterError(e.message, false)
  if (e instanceof FundError) return e
  const cancelled = /reject|cancel|denied|abort/i.test(
    e instanceof Error ? e.message : String(e)
  )
  return new RegisterError(
    cancelled
      ? "You cancelled the approval, so private payments are still off."
      : "Turning on private payments didn’t go through.",
    cancelled
  )
}

/**
 * Steps 3 and 4: the owner's signature over the deposits (and the registration) and Typhoon's fee
 * to the treasury, the proof, and the paymaster sending it (it pays the gas and the pool's fee,
 * and sends only what pays Typhoon's).
 */
async function proveAndSettle(
  p: VaultProofParams,
  block: number,
  fee: AgentFee,
  step: (s: FundStep) => void,
  deposits: { token: bigint; amount: bigint }[],
  register: boolean
): Promise<string> {
  // The owner key signs in the browser: straight to the proof.
  step({ step: "proving" })
  const chainFelt = shortString.encodeShortString(p.chainId) as
    "0x534e5f5345504f4c4941" | "0x534e5f4d41494e"
  const transfers = createPrivateTransfers({
    account: {
      address: h(p.vault),
      signer: new TyphoonOwnerSigner({
        vault: p.vault,
        pool: p.pool,
        chainId: p.chainId,
        ownerPrivateKey: p.ownerPrivateKey,
      }),
    },
    viewingKeyProvider: { getViewingKey: async () => p.viewingKey },
    provingProvider: p.proverUrl
      ? new ProvingServiceProofProvider(p.proverUrl, chainFelt, {
          requestTimeoutMs: 15 * 60_000,
        })
      : new PaymasterProofProvider(
          p.paymasterUrl,
          new ProvingServiceProofProvider("http://localhost", chainFelt)
        ),
    // Object.create: the discovery wraps the contract's methods in a proxy, which a starknet.js
    // Contract's read-only properties refuse (as e2e/sepolia/lib/strk20.ts does).
    discoveryProvider: new ContractDiscoveryProvider(
      Object.create(
        new Contract({
          abi: PrivacyPoolABI,
          address: h(p.pool),
          providerOrAccount: new RpcProvider({
            nodeUrl: p.rpcUrl,
            blockIdentifier: block,
          }),
        }).typedv2(PrivacyPoolABI)
      ),
      { rateLimit: { concurrency: 4 } }
    ),
    poolContractAddress: h(p.pool),
  } as Parameters<typeof createPrivateTransfers>[0])
  // Typhoon's fee: out of the STRK this deposits, or else the vault's own STRK notes (then the
  // SDK finds and spends them, and the change comes back to the vault).
  const depositedStrk = deposits.find((d) => d.token === STRK)?.amount ?? 0n
  const spendNotes = fee.amount > depositedStrk
  let builder = transfers.build({
    autoSetup: true,
    provingBlockId: block,
    ...(spendNotes
      ? { autoDiscover: { notes: "refresh", channels: "refresh" }, autoSelectNotes: "naive" }
      : {}),
  })
  if (register) builder = builder.register()
  for (const d of deposits)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    builder = builder.with(h(d.token), (t: any) => t.deposit({ amount: d.amount }))
  if (fee.amount > 0n)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    builder = builder.with(h(STRK), (t: any) => t.withdraw({ recipient: h(fee.treasury), amount: fee.amount }))
  const { callAndProof } = await (spendNotes ? builder.surplusTo(h(p.vault)) : builder).execute()

  step({ step: "finishing" })
  const hash = await settle(p.paymasterUrl, callAndProof.call, callAndProof.proof)
  await confirmTransaction(p.provider, hash)
  step({ step: "done", hash })
  return hash
}

/** What the vault holds privately in one token: the sum of its unspent STRK20 notes. */
export interface PrivateBalance {
  token: bigint
  amount: bigint
}

/**
 * The vault's private balance, per token: its unspent notes in the STRK20 pool, found and
 * decrypted with the vault's viewing key (the same discovery the agent pays from). Read-only:
 * nothing is signed or sent.
 */
export async function privateBalances(p: {
  rpcUrl: string
  pool: bigint
  vault: bigint
  viewingKey: bigint
}): Promise<PrivateBalance[]> {
  const discovery = new ContractDiscoveryProvider(
    // Object.create: see proveAndSettle.
    Object.create(
      new Contract({
        abi: PrivacyPoolABI,
        address: h(p.pool),
        providerOrAccount: new RpcProvider({ nodeUrl: p.rpcUrl }),
      }).typedv2(PrivacyPoolABI)
    ),
    { rateLimit: { concurrency: 4 } }
  )
  const { notes } = await discovery.discoverNotes(p.vault, p.viewingKey)
  const out: PrivateBalance[] = []
  for (const [token, list] of notes.entries()) {
    const amount = list.reduce((sum, n) => sum + BigInt(n.amount), 0n)
    if (amount > 0n) out.push({ token: BigInt(token), amount })
  }
  return out
}
