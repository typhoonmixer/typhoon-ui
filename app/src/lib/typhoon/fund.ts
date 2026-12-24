// Agent creation, private balances and settlement of previously approved deposits.
// No wallet transfers to the vault, including STRK fee advances.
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
  getPoolPublicKey,
  ownerCalls,
  type AgentFee,
} from "./core/index.ts"
import { PaymasterProofProvider, settle } from "./paymaster.ts"
import { readProvider } from "./rpc.ts"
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

/** Legacy script input. Settlement never calls the wallet. */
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
const h = (x: bigint) => num.toHex(x)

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

/** Only the wallet handles the depositor's privacy keys. Both actions settle atomically. */
export async function depositToAgent(p: {
  provider: RpcProvider
  wallet: { request(call: { type: string; params?: unknown }): Promise<unknown> }
  pool: bigint
  vault: bigint
  viewingPublicKey: bigint
  token: bigint
  amount: bigint
  stillSelected: () => boolean
  onStep: (step: FundStep) => void
}): Promise<string> {
  if (p.amount <= 0n || p.token <= 0n || p.vault <= 0n || p.pool <= 0n)
    throw new FundError("Invalid deposit details.")
  const key = await getPoolPublicKey(p.provider, p.pool, p.vault)
  if (!key || key !== p.viewingPublicKey)
    throw new FundError("The agent’s STRK20 registration could not be verified. No request was sent.")
  if (!p.stillSelected())
    throw new FundError("The agent, account or network changed. Check your selection.")
  const token = h(p.token)
  const amount = h(p.amount)
  p.onStep({ step: "wallet-send" })
  const result = await p.wallet.request({
    type: "wallet_strk20InvokeTransaction",
    params: {
      actions: [
        { type: "deposit", token, amount },
        { type: "transfer", token, amount, recipient: h(p.vault) },
      ],
    },
  })
  const hash = (result as { transaction_hash?: unknown } | null)?.transaction_hash
  if (typeof hash !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(hash) || !BigInt(hash))
    throw new FundError("No transaction hash was returned. Check your wallet activity before trying again.")
  p.onStep({ step: "finishing" })
  await confirmTransaction(p.provider, hash)
  return hash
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

/** Only finish previously funded, approved deposits. Never source a shortfall from the owner. */
async function requireParked(p: VaultProofParams, deposits: { token: bigint; amount: bigint }[]) {
  const ready = await Promise.all(deposits.map((d) => parked(p, d.token, d.amount)))
  if (!ready.every(Boolean)) {
    throw new FundError("Public funding is disabled. Use a private STRK20 transfer after registration.")
  }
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

/** Legacy settlement only, never transfer funds to an agent or register on deposit. */
export async function fundVault(p: FundParams): Promise<string> {
  if (!p.registered || !(await getPoolPublicKey(p.provider, p.pool, p.vault)))
    throw new FundError("Register the agent first. Public funding is disabled.")
  const step = p.onStep ?? (() => {})
  step({ step: "preparing" })
  const [fee, held] = await Promise.all([
    getAgentFee(p.provider, p.registry),
    privateStrk(p),
  ])
  const isStrk = p.token === STRK
  const topUp = feeTopUp(held + (isStrk ? p.amount : 0n), fee.amount)
  const deposits = isStrk
    ? [{ token: STRK, amount: p.amount + topUp }]
    : [{ token: p.token, amount: p.amount }, ...(topUp > 0n ? [{ token: STRK, amount: topUp }] : [])]
  await requireParked(p, deposits)
  try {
    const block = await provingBlockAfter(p, undefined, step)
    return await proveAndSettle(p, block, fee, step, deposits, false)
  } catch (e) {
    if (e instanceof FundError) throw e
    throw new FundError("Settlement failed. The existing tokens may still be public. Do not resend them.")
  }
}

export async function registerVault(
  p: VaultProofParams & { readyFrom?: number }
): Promise<string> {
  const step = p.onStep ?? (() => {})
  step({ step: "preparing" })
  const fee = await getAgentFee(p.provider, p.registry)
  const topUp = feeTopUp(0n, fee.amount)
  const deposits = topUp > 0n ? [{ token: STRK, amount: topUp }] : []
  try {
    await requireParked(p, deposits)
    const block = await provingBlockAfter(p, p.readyFrom, step)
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
 * The owner's signature over the deposits (and the registration) and Typhoon's fee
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
          providerOrAccount: readProvider(p.rpcUrl, { blockIdentifier: block }),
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
        providerOrAccount: readProvider(p.rpcUrl),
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
