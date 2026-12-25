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
  TransactionUnconfirmedError,
  TyphoonOwnerSigner,
  confirmTransaction,
  getAgentFee,
  getPoolPublicKey,
  ownerCalls,
  type AgentFee,
} from "./core/index.ts"
import { type HeldDeposit, type HeldStore } from "./held-deposit.ts"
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
  /** `alone`: the deposit without the private transfer, which the owner sends next. */
  | { step: "wallet-send"; alone?: boolean; topUp?: string }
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

/** What a wallet's STRK20 refusal means: its error code (wallet API), or the words in its message. */
export type WalletRefusal = "cancelled" | "unregistered" | "short" | "leak" | "unsupported"

export function walletRefusal(e: unknown): WalletRefusal | undefined {
  const { code, message } = (typeof e === "object" && e !== null ? e : {}) as { code?: unknown; message?: unknown }
  const text = typeof message === "string" ? message : String(e)
  if (code === 113 || /USER_REFUSED|reject|cancel|denied|user abort/i.test(text)) return "cancelled"
  if (code === 118 || /NOT_REGISTERED/i.test(text)) return "unregistered"
  if (code === 119 || /INSUFFICIENT_PRIVATE_BALANCE/i.test(text)) return "short"
  if (code === 120 || /PRIVACY_LEAK/i.test(text)) return "leak"
  if (code === 4200 || code === -32601 || /unsupported|not supported|method not found|not implemented|4200|-32601/i.test(text))
    return "unsupported"
  return undefined
}

/** Blocks after a deposit before a transfer may spend it: a proof reads 10 back; two for slower nodes. */
const SPENDABLE_AFTER = 12
/** How far back `channelOpen` looks: past any block the wallet may prove against. */
const CHANNEL_DEPTH = 30

/**
 * Whether the wallet `sender` already has its STRK20 channel to the vault (it paid the vault before),
 * read with the vault's viewing key. Its transfers to the vault then publish no address at all.
 */
export async function channelOpen(p: {
  rpcUrl: string
  pool: bigint
  vault: bigint
  viewingKey: bigint
  sender: bigint
}): Promise<boolean> {
  const block = (await readProvider(p.rpcUrl).getBlockNumber()) - CHANNEL_DEPTH
  // Asked for a token nobody has, it reads the channels and skips every note in them.
  const { cursor } = await discovery(p, block).discoverNotes(p.vault, p.viewingKey, { tokens: [1n] })
  return cursor.incomingChannels.has(p.sender)
}

export interface DepositParams {
  provider: RpcProvider
  wallet: { request(call: { type: string; params?: unknown }): Promise<unknown> }
  pool: bigint
  vault: bigint
  viewingPublicKey: bigint
  token: bigint
  /** The token's. */
  decimals: number
  amount: bigint
  /** Whether the wallet's channel to the vault is open (`channelOpen`). */
  channelOpen: () => Promise<boolean>
  /** What earlier requests deposited for this agent and didn't send yet. */
  held: HeldStore
  stillSelected: () => boolean
  onStep: (step: FundStep) => void
  /** Poll interval while waiting for blocks, ms. */
  pollMs?: number
}

/** `sent`: what reached the agent. 0n when this only deposited (`deposited`): the transfer is next. */
export interface DepositResult {
  hash: string
  deposited: bigint
  sent: bigint
}

/**
 * One wallet request that moves `amount` from the owner's wallet towards the agent's private balance.
 *
 * A deposit publishes the wallet's address. The first transfer to an agent opens the wallet's channel
 * to it, which publishes the agent's. In one transaction the two would say whose agent it is, so the
 * first time this only deposits, into the wallet's own private balance (`held`); calling it again
 * sends the transfer, in a transaction that names the agent and nobody else. Once the channel is open
 * a transfer names no one, and one transaction does both.
 *
 * Only the wallet handles the depositor's privacy keys.
 */
export async function depositToAgent(p: DepositParams): Promise<DepositResult> {
  if (p.amount <= 0n || p.token <= 0n || p.vault <= 0n || p.pool <= 0n)
    throw new FundError("Invalid deposit details.")
  const key = await getPoolPublicKey(p.provider, p.pool, p.vault)
  if (!key || key !== p.viewingPublicKey)
    throw new FundError("The agent’s STRK20 registration could not be verified. No request was sent.")

  let held = p.held.read()
  if (held?.pending) {
    // The last request's result wasn't read. A transfer that did go through is this one: done.
    const { pending, ...rest } = held
    p.onStep({ step: "sending" })
    try {
      held = await settled(p, rest, pending)
      if (pending.sent > 0n) return { hash: pending.hash, deposited: pending.deposit, sent: pending.sent }
    } catch (e) {
      if (e instanceof TransactionUnconfirmedError)
        throw new FundError("Your last request isn’t confirmed yet. Wait a minute, then try again.")
      held = p.held.read()
    }
  }
  const before = held?.amount ?? 0n
  const need = p.amount > before ? p.amount - before : 0n
  // A channel that can't be read counts as closed: depositing alone never names the agent.
  let send = need === 0n || (await p.channelOpen().catch(() => false))
  if (send && held) await provingBlockAfter(p, held.block + SPENDABLE_AFTER - 10, p.onStep)
  if (!p.stillSelected())
    throw new FundError("The agent, account or network changed. Check your selection.")

  const token = h(p.token)
  const request = async (): Promise<string> => {
    p.onStep(need > 0n ? { step: "wallet-send", alone: !send } : { step: "wallet-sign" })
    const result = await p.wallet.request({
      type: "wallet_strk20InvokeTransaction",
      params: {
        actions: [
          ...(need > 0n ? [{ type: "deposit", token, amount: h(need) }] : []),
          ...(send ? [{ type: "transfer", token, amount: h(p.amount), recipient: h(p.vault) }] : []),
        ],
      },
    })
    const hash = (result as { transaction_hash?: unknown } | null)?.transaction_hash
    if (typeof hash !== "string" || !/^0x[0-9a-f]{1,64}$/i.test(hash) || !BigInt(hash))
      throw new FundError("No transaction hash was returned. Check your wallet activity before trying again.")
    return hash
  }
  try {
    const hash = await request().catch((e) => {
      // The wallet still has to open the channel, so it refuses to do both at once: deposit only.
      if (!send || need === 0n || walletRefusal(e) !== "leak") throw e
      send = false
      return request()
    })
    const pending = { hash, deposit: need, sent: send ? p.amount : 0n }
    if (held || !send) p.held.write({ amount: before, decimals: p.decimals, block: held?.block ?? 0, pending })
    p.onStep({ step: send ? "finishing" : "sending" })
    await settled(p, held, pending)
    return { hash, deposited: need, sent: pending.sent }
  } catch (e) {
    throw need === 0n ? transferFailure(e) : e
  }
}

/** Waits for a request's result and keeps `held` true to it; a request that failed changes nothing. */
async function settled(
  p: DepositParams,
  before: HeldDeposit | undefined,
  { hash, deposit, sent }: NonNullable<HeldDeposit["pending"]>
): Promise<HeldDeposit | undefined> {
  try {
    await confirmTransaction(p.provider, hash)
  } catch (e) {
    if (!(e instanceof TransactionUnconfirmedError)) p.held.write(before?.amount ? before : undefined)
    throw e
  }
  // Sent: the channel is open now, so what a smaller transfer left stays in the wallet's own balance.
  const held =
    sent > 0n
      ? undefined
      : { amount: (before?.amount ?? 0n) + deposit, decimals: p.decimals, block: await p.provider.getBlockNumber() }
  p.held.write(held)
  return held
}

/** Why the transfer of a deposit that waits in the wallet's private balance failed. It is still there. */
function transferFailure(e: unknown): unknown {
  if (e instanceof FundError || e instanceof TransactionUnconfirmedError) return e
  const safe = "Your deposit is safe in your own private balance"
  switch (walletRefusal(e)) {
    case "cancelled":
      return new FundError(`You cancelled the private transfer in your wallet. ${safe}: send it whenever you’re ready.`)
    case "short":
      return new FundError(
        "Your wallet’s fee comes out of your private balance, which doesn’t cover it on top of this amount. Enter a slightly smaller amount to send. Nothing is deposited again."
      )
    case "leak":
      return new FundError(
        `Your wallet wants more time between your deposit and this transfer, so nobody can connect the two. ${safe}: try again later.`
      )
    default:
      return new FundError(`The private transfer didn’t go through. ${safe}: try again.`)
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
  p: Pick<VaultProofParams, "provider" | "pollMs">,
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

/** The wallet's one transaction of a public deposit: the tokens to the vault, and the vault approving the pool. */
export function fundCalls(p: {
  deposits: { token: bigint; amount: bigint }[]
  vault: bigint
  pool: bigint
  chainId: string
  ownerPrivateKey: bigint
  ownerNonce: bigint
}): Call[] {
  const u256 = (x: bigint) => [h(x & ((1n << 128n) - 1n)), h(x >> 128n)]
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

/**
 * For a wallet that can't make private deposits, and only once the owner accepted what it shows: a
 * public transfer to the vault, which links the wallet to the agent for good, then made private there
 * (proven and sent through the paymaster). Tokens an interrupted try left in the vault aren't sent twice.
 */
export async function depositPublicly(p: FundParams): Promise<string> {
  const step = p.onStep ?? (() => {})
  step({ step: "preparing" })
  if (!(await getPoolPublicKey(p.provider, p.pool, p.vault))) throw new FundError("Finish setting up this agent first.")
  const [fee, held] = await Promise.all([getAgentFee(p.provider, p.registry), privateStrk(p)])
  const isStrk = p.token === STRK
  const topUp = feeTopUp(held + (isStrk ? p.amount : 0n), fee.amount)
  const deposits = isStrk
    ? [{ token: STRK, amount: p.amount + topUp }]
    : [{ token: p.token, amount: p.amount }, ...(topUp > 0n ? [{ token: STRK, amount: topUp }] : [])]
  let sentAt: number | undefined
  if (!(await Promise.all(deposits.map((d) => parked(p, d.token, d.amount)))).every(Boolean)) {
    for (const d of deposits)
      if ((await tokenBalance(p.provider, d.token, BigInt(p.wallet.address))) < d.amount)
        throw new FundError(
          topUp > 0n
            ? `Your wallet doesn’t hold enough for this and ${topUp / ONE_STRK} STRK for the agent’s fees.`
            : "Your wallet doesn’t hold that much of this token."
        )
    const calls = fundCalls({ ...p, deposits, ownerNonce: await ownerNonce(p.provider, p.vault) })
    step({ step: "wallet-send", topUp: topUp > 0n ? `${topUp / ONE_STRK} STRK` : undefined })
    const { transaction_hash } = await p.wallet.execute(calls)
    step({ step: "sending" })
    const receipt = await confirmTransaction(p.provider, transaction_hash)
    sentAt = Number((receipt as unknown as { block_number: number }).block_number)
  }
  try {
    return await proveAndSettle(p, await provingBlockAfter(p, sentAt, step), fee, step, deposits, false)
  } catch (e) {
    if (e instanceof FundError) throw e
    throw new FundError(
      "Your tokens reached the agent, but making them usable failed. Add the same amount again in a few minutes to finish: they won’t be sent twice."
    )
  }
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
    discoveryProvider: discovery(p, block),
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

/** What the pool holds for an account, found and decrypted with its viewing key, at `block` (default: now). */
function discovery(p: { rpcUrl: string; pool: bigint }, block?: number): ContractDiscoveryProvider {
  return new ContractDiscoveryProvider(
    // Object.create: the discovery wraps the contract's methods in a proxy, which a starknet.js
    // Contract's read-only properties refuse (as e2e/sepolia/lib/strk20.ts does).
    Object.create(
      new Contract({
        abi: PrivacyPoolABI,
        address: h(p.pool),
        providerOrAccount: readProvider(p.rpcUrl, block === undefined ? {} : { blockIdentifier: block }),
      }).typedv2(PrivacyPoolABI)
    ),
    { rateLimit: { concurrency: 4 } }
  )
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
  const { notes } = await discovery(p).discoverNotes(p.vault, p.viewingKey)
  const out: PrivateBalance[] = []
  for (const [token, list] of notes.entries()) {
    const amount = list.reduce((sum, n) => sum + BigInt(n.amount), 0n)
    if (amount > 0n) out.push({ token: BigInt(token), amount })
  }
  return out
}
