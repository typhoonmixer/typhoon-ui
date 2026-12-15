// The agent's gas account ("submitter"): an OpenZeppelin account whose key is derived from the
// owner's vault-keys signature (keys.ts, `submitterKeyFromSeed`). It only sends the settle
// transaction of each payment and pays its gas in STRK; it learns nothing about the vault.
//
// Lifecycle: the address is counterfactual, so the owner can fund it (send STRK) before it
// exists; the agent deploys it with deploy_account on first use, paying from that balance.

import { Account, type BigNumberish, type Call, type RpcProvider, num } from "starknet";
import { typhoonErrorFrom } from "./guardrails.ts";
import { STRK_TOKEN, submitterDeployment } from "./keys.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const U128 = (1n << 128n) - 1n;

/**
 * A transaction was sent, but whether it succeeded could not be read (the wait timed out, the
 * node failed). It may still go through, so sending it again could do it twice.
 */
export class TransactionUnconfirmedError extends Error {
  readonly transactionHash: string;

  constructor(transactionHash: string, cause: unknown) {
    super(
      `transaction ${transactionHash} was sent but its result could not be read (${cause instanceof Error ? cause.message : String(cause)})`,
    );
    this.transactionHash = transactionHash;
    this.name = "TransactionUnconfirmedError";
  }
}

/**
 * Waits for a transaction and returns its receipt, or throws if it did not succeed. starknet.js's
 * `waitForTransaction` resolves for a transaction that was included but reverted, so on its own
 * a refused call (say `TY_NOT_OWNER`) would look done. A Typhoon revert comes back as its
 * `TyphoonError`; a result that could not be read as `TransactionUnconfirmedError`.
 */
export async function confirmTransaction(provider: Pick<RpcProvider, "waitForTransaction">, transactionHash: string) {
  let receipt: Awaited<ReturnType<RpcProvider["waitForTransaction"]>>;
  try {
    receipt = await provider.waitForTransaction(transactionHash);
  } catch (error) {
    throw new TransactionUnconfirmedError(transactionHash, error);
  }
  if (receipt.isSuccess()) return receipt;
  const reason = receipt.isReverted() ? receipt.revert_reason : undefined;
  throw typhoonErrorFrom(reason) ?? new Error(`transaction ${transactionHash} failed${reason ? `: ${reason}` : ""}`);
}

export interface SubmitterStatus {
  address: bigint;
  deployed: boolean;
  /** STRK balance in fri (1 STRK = 1e18). */
  strkBalance: bigint;
}

export async function isDeployed(provider: RpcProvider, address: BigNumberish): Promise<boolean> {
  try {
    await provider.getClassHashAt(num.toHex(address));
    return true;
  } catch {
    return false;
  }
}

export async function strkBalance(provider: RpcProvider, address: BigNumberish): Promise<bigint> {
  const [low, high] = (
    await provider.callContract({ contractAddress: STRK_TOKEN, entrypoint: "balance_of", calldata: [num.toHex(address)] })
  ).map(big);
  return low + ((high ?? 0n) << 128n);
}

export async function submitterStatus(provider: RpcProvider, address: BigNumberish): Promise<SubmitterStatus> {
  const [deployed, balance] = await Promise.all([isDeployed(provider, address), strkBalance(provider, address)]);
  return { address: big(address), deployed, strkBalance: balance };
}

/**
 * The submitter as a starknet.js Account, deploying it first if needed (deploy_account, paid from
 * the STRK the owner sent to its counterfactual address). `address` defaults to the derived
 * OZ address; pass it only to use a different, already-deployed account.
 */
export async function ensureSubmitterAccount(
  provider: RpcProvider,
  submitterPrivateKey: BigNumberish,
  address?: BigNumberish,
): Promise<Account> {
  const deployment = submitterDeployment(submitterPrivateKey);
  const target = address !== undefined && address !== "" ? num.toHex(address) : deployment.contractAddress;
  const account = new Account({ provider, address: target, signer: num.toHex(submitterPrivateKey) });
  if (await isDeployed(provider, target)) return account;
  if (big(target) !== big(deployment.contractAddress)) {
    throw new Error(`submitter account ${target} is not deployed and is not the derived address`);
  }
  if ((await strkBalance(provider, target)) === 0n) {
    throw new Error(`submitter account ${target} has no STRK: ask your human to fund it from the Typhoon app`);
  }
  const { transaction_hash } = await account.deployAccount(deployment);
  await confirmTransaction(provider, transaction_hash);
  return account;
}

/**
 * The STRK `approve(pool, fee)` that rides with every `apply_actions`: the pool takes its fee from
 * the transaction's sender (`collect_fee`, a `transfer_from`), so without it the settle reverts.
 */
export function poolFeeApproval(pool: BigNumberish, fee: bigint): Call {
  return {
    contractAddress: STRK_TOKEN,
    entrypoint: "approve",
    calldata: [num.toHex(pool), num.toHex(fee & U128), num.toHex(fee >> 128n)],
  };
}

/** A STRK `transfer(to, amount)` call (u256 as low, high). */
export function strkTransfer(to: BigNumberish, amount: bigint): Call {
  return {
    contractAddress: STRK_TOKEN,
    entrypoint: "transfer",
    calldata: [num.toHex(to), num.toHex(amount & U128), num.toHex(amount >> 128n)],
  };
}

type Bounds = Record<string, { max_amount: BigNumberish; max_price_per_unit: BigNumberish } | number>;

/** The most a V3 transaction with these resource bounds and tip can be charged, in fri. */
export function maxFeeOf(resourceBounds: Bounds, tip: BigNumberish = 0n): bigint {
  let fee = 0n;
  for (const bound of Object.values(resourceBounds)) {
    if (typeof bound === "object") fee += big(bound.max_amount) * big(bound.max_price_per_unit);
  }
  const l2 = resourceBounds.l2_gas;
  return fee + (typeof l2 === "object" ? big(tip) * big(l2.max_amount) : 0n);
}

/** What `sweepSubmitter` needs from a starknet.js `Account` (injectable for tests). */
export interface SweepAccount {
  estimateAccountDeployFee(payload: never, details: never): Promise<{ resourceBounds: unknown }>;
  deployAccount(payload: never, details: never): Promise<{ transaction_hash: string }>;
  estimateInvokeFee(calls: Call, details: never): Promise<{ resourceBounds: unknown }>;
  execute(calls: Call, details: never): Promise<{ transaction_hash: string }>;
}

export interface SweepResult {
  address: bigint;
  /** Set when the account had been funded but never deployed, so it was deployed first. */
  deployTransactionHash?: string;
  /** The transfer to `to`; unset when, after deploying, too little was left to pay for it. */
  transactionHash?: string;
  /** STRK sent to `to`, in fri. */
  amount: bigint;
}

/**
 * Moves the STRK left in a gas (submitter) account to `to` — the owner's wallet, e.g. after the
 * agent key rotated. The owner can sign for it because its key is derived from the owner's
 * vault-keys signature (`submitterKeyFromSeed(seed, i)`). An account funded but never deployed is
 * deployed first (paid from its own balance). The transfer pins its resource bounds and sends the
 * balance minus their maximum fee, so what stays behind is at most that fee margin. Returns
 * undefined when there is nothing worth recovering (no balance, or less than the fees).
 */
export async function sweepSubmitter(
  provider: RpcProvider,
  submitterPrivateKey: BigNumberish,
  to: BigNumberish,
  opts: { account?: SweepAccount } = {},
): Promise<SweepResult | undefined> {
  const deployment = submitterDeployment(submitterPrivateKey);
  const address = big(deployment.contractAddress);
  const account: SweepAccount =
    opts.account ??
    (new Account({ provider, address: deployment.contractAddress, signer: num.toHex(submitterPrivateKey) }) as never);
  const noTip = { tip: 0n };
  let balance = await strkBalance(provider, address);
  if (balance === 0n) return undefined;

  let deployTransactionHash: string | undefined;
  if (!(await isDeployed(provider, address))) {
    const estimate = await account.estimateAccountDeployFee(deployment as never, noTip as never);
    if (balance <= maxFeeOf(estimate.resourceBounds as Bounds)) return undefined;
    const details = { ...noTip, resourceBounds: estimate.resourceBounds };
    ({ transaction_hash: deployTransactionHash } = await account.deployAccount(deployment as never, details as never));
    await confirmTransaction(provider, deployTransactionHash);
    balance = await strkBalance(provider, address);
  }

  // The fee does not depend on the amount moved: estimate with 1 fri, send balance - max fee.
  const estimate = await account.estimateInvokeFee(strkTransfer(to, 1n), noTip as never);
  const amount = balance - maxFeeOf(estimate.resourceBounds as Bounds);
  if (amount <= 0n) return deployTransactionHash ? { address, deployTransactionHash, amount: 0n } : undefined;
  const details = { ...noTip, resourceBounds: estimate.resourceBounds };
  const { transaction_hash } = await account.execute(strkTransfer(to, amount), details as never);
  await confirmTransaction(provider, transaction_hash);
  return { address, deployTransactionHash, transactionHash: transaction_hash, amount };
}
