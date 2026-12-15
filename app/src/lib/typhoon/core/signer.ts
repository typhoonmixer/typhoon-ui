/* eslint-disable @typescript-eslint/no-unused-vars -- starknet.js SignerInterface methods this signer refuses */
// starknet.js signers that make the STRK20 SDK produce Typhoon-authorized proofs.
//
// The STRK20 SDK (`createPrivateTransfers({ account: { address, signer } })`) builds the virtual
// transaction for the vault and calls `signer.signTransaction([compile_actions call], details)`.
// These signers receive the full `compile_actions` calldata — every note, recipient and amount —
// so the agent signer can re-run the guardrails locally on exactly what it is about to sign.

import {
  type BigNumberish,
  type Call,
  type DeclareSignerDetails,
  type DeployAccountSignerDetails,
  type InvocationsSignerDetails,
  type Signature,
  type SignerInterface,
  type TypedData,
  CallData,
  ec,
  hash,
  num,
} from "starknet";
import { type ClientAction, decodeCompileCalldata } from "./actions.ts";
import { actionsHash, agentAuthorizationHash, ownerAuthorizationHash } from "./auth.ts";
import { ROLE_AGENT, ROLE_OWNER } from "./constants.ts";
import { derivePublicKey } from "./crypto.ts";
import { TyphoonError } from "./guardrails.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const hex = (x: bigint): string => num.toHex(x);
const COMPILE_ACTIONS = big(hash.getSelectorFromName("compile_actions"));

interface VaultBinding {
  vault: BigNumberish;
  pool: BigNumberish;
  /** Defaults to the chain id the STRK20 SDK passes in the signer details. */
  chainId?: BigNumberish;
}

/** Extracts the single `compile_actions` call the pool will validate, refusing anything else. */
function compileCalldataOf(transactions: Call[], vault: bigint, pool: bigint): bigint[] {
  if (transactions.length !== 1) throw new TyphoonError("TY_EXPECTED_ONE_CALL");
  const [call] = transactions;
  if (big(call.contractAddress) !== pool) throw new TyphoonError("TY_WRONG_POOL");
  const entry = call.entrypoint.startsWith("0x") ? big(call.entrypoint) : big(hash.getSelectorFromName(call.entrypoint));
  if (entry !== COMPILE_ACTIONS) throw new TyphoonError("TY_WRONG_SELECTOR");
  const calldata = CallData.toCalldata(call.calldata ?? []).map(big);
  if (calldata[0] !== vault) throw new TyphoonError("TY_WRONG_USER");
  return calldata;
}

export interface AgentSignerOptions extends VaultBinding {
  agentPrivateKey: BigNumberish;
  /**
   * Runs before signing with the decoded actions; throw to refuse. `TyphoonAgent` installs the
   * guardrails pre-flight here, so the agent key never signs a transaction the vault would
   * reject.
   */
  preflight?: (actions: ClientAction[], calldata: bigint[]) => void | Promise<void>;
}

/** The AI agent's signer. Signatures are `['agent', r, s]`. */
export class TyphoonAgentSigner implements SignerInterface {
  private readonly key: bigint;
  private readonly vault: bigint;
  private readonly pool: bigint;
  preflight?: AgentSignerOptions["preflight"];

  private readonly opts: AgentSignerOptions;

  constructor(opts: AgentSignerOptions) {
    this.opts = opts;
    this.key = big(opts.agentPrivateKey);
    this.vault = big(opts.vault);
    this.pool = big(opts.pool);
    this.preflight = opts.preflight;
  }

  async getPubKey(): Promise<string> {
    return hex(derivePublicKey(this.key));
  }

  async signTransaction(transactions: Call[], details: InvocationsSignerDetails): Promise<Signature> {
    const calldata = compileCalldataOf(transactions, this.vault, this.pool);
    if (this.preflight) await this.preflight(decodeCompileCalldata(calldata).actions, calldata);
    const chainId = this.opts.chainId ?? details.chainId;
    const messageHash = agentAuthorizationHash({
      chainId,
      vault: this.vault,
      pool: this.pool,
      actionsHash: actionsHash(calldata),
    });
    const sig = ec.starkCurve.sign(hex(messageHash), hex(this.key));
    return [hex(ROLE_AGENT), hex(sig.r), hex(sig.s)];
  }

  async signMessage(_typedData: TypedData, _accountAddress: string): Promise<Signature> {
    throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
  }

  async signDeployAccountTransaction(_t: DeployAccountSignerDetails): Promise<Signature> {
    throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
  }

  async signDeclareTransaction(_t: DeclareSignerDetails): Promise<Signature> {
    throw new Error("TyphoonAgentSigner only signs STRK20 transactions of its vault");
  }
}

export interface OwnerSignerOptions extends VaultBinding {
  /** The vault's owner key (`ownerKeyFromSeed`): it stays in the owner's browser. */
  ownerPrivateKey: BigNumberish;
}

/**
 * The human's signer for vault actions outside the guardrails: registering the vault in STRK20,
 * shielding funds into it, or pulling everything back. Signatures are `['owner', r, s]` by the
 * vault's owner key — no wallet prompt and no wallet address.
 */
export class TyphoonOwnerSigner implements SignerInterface {
  private readonly key: bigint;
  private readonly vault: bigint;
  private readonly pool: bigint;

  private readonly opts: OwnerSignerOptions;

  constructor(opts: OwnerSignerOptions) {
    this.opts = opts;
    this.key = big(opts.ownerPrivateKey);
    this.vault = big(opts.vault);
    this.pool = big(opts.pool);
  }

  async getPubKey(): Promise<string> {
    return hex(derivePublicKey(this.key));
  }

  async signTransaction(transactions: Call[], details: InvocationsSignerDetails): Promise<Signature> {
    const calldata = compileCalldataOf(transactions, this.vault, this.pool);
    const messageHash = this.hashFor(this.opts.chainId ?? details.chainId, calldata);
    const sig = ec.starkCurve.sign(hex(messageHash), hex(this.key));
    return [hex(ROLE_OWNER), hex(sig.r), hex(sig.s)];
  }

  /** The hash the owner key signs (for verification and tests). */
  hashFor(chainId: BigNumberish, compileCalldata: bigint[]): bigint {
    return ownerAuthorizationHash({
      chainId,
      vault: this.vault,
      pool: this.pool,
      actionsHash: actionsHash(compileCalldata),
    });
  }

  async signMessage(_typedData: TypedData, _accountAddress: string): Promise<Signature> {
    throw new Error("TyphoonOwnerSigner only signs STRK20 transactions of its vault");
  }

  async signDeployAccountTransaction(_t: DeployAccountSignerDetails): Promise<Signature> {
    throw new Error("not supported");
  }

  async signDeclareTransaction(_t: DeclareSignerDetails): Promise<Signature> {
    throw new Error("not supported");
  }
}
