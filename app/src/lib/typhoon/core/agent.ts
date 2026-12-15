// The agent side: know its limits, then declare a payment or a contract interaction and run it
// through the STRK20 SDK as one guarded proof and one atomic settle. The agent can decrypt the
// guardrails to know its limits (`limits`), but cannot change or get around them: only the proof
// decides.
//
//   1. pick the proving block (latest - 10, as STRK20 requires) and find the vault's next free
//      spend-record slot (whether a slot is taken is public; only the viewing key decrypts it);
//   2. declare the payment (`GuardedPayment`: what leaves the vault, to whom), or the contract
//      interaction (which DeFi protocol's STRK20 adapter, what goes in, the least that must come
//      back into the vault's open note);
//   2b. run the derive's checks locally on the decrypted guardrails and latest spend record
//      (`checkGuardrails`): a payment they refuse fails at once, with the same code, no proof made;
//   3. build with the STRK20 SDK: the transfer + `.computeAndInvoke(declaration)`; the SDK asks
//      the TyphoonAgentSigner to sign, which first checks the compiled actions match the
//      declaration (the same check the vault makes);
//   4. the SDK proves: the guardrails derive decrypts the guardrails, enforces them and computes
//      the new spend record; a violation means no proof, and the error names the rule;
//   5. submit `apply_actions` with the proof, and the approval of the pool's fee: verification,
//      transfer, record write and, for an interaction, the protocol call settle together or not
//      at all.
//
// Two protocol uses take another shape, because the pool allows one call per transaction:
//   - a bridge out (Privacy Bridge) is two transactions. The first is guarded like a payment: the
//     amount leaves the vault's notes for the registry, the derive counts it and checks the
//     recipient, and the settle puts it back into a new note of the vault's, reserved for exactly
//     that burn (`execute`). The second spends that note on that burn and nothing else (`release`),
//     which the vault checks against the reservation and the registry against the guardrails.
//   - a claim of a transfer bridged in only brings value in (`claim`): the vault lets it create
//     notes of its own and nothing else, and the owner must list the protocol.
//   - a shadow account (StarkWare's Shadow Accounts, ./shadow.ts) is funded by a guarded
//     transaction (`execute`: the derive recomputes the account from the vault's identity and
//     counts the amount), then used by calls that only bring value in (`shadowCall`): the shadow
//     account makes the agent's calls (any app: Typhoon does not check them), and pays what it
//     holds back into the vault's notes.

import { type BigNumberish, type BlockIdentifier, type Call, type RpcProvider, num } from "starknet";
import {
  type BridgeOut,
  type ContractInteraction,
  type GuardedPayment,
  type ShadowFunding,
  buyParamsCalldata,
  checkAgentInflow,
  checkAgentRelease,
  checkAgentTransaction,
  encodeGuardedPayment,
  vaultSlotId,
} from "./actions.ts";
import { TyphoonReader, getPoolFee } from "./chain.ts";
import { PROVING_BLOCK_LAG } from "./constants.ts";
import {
  computeIdentityKey,
  computeNoteId,
  derivePublicKey,
  randomFelt,
  reservationHash,
  shadowAccountAddress,
  stateSlotId,
} from "./crypto.ts";
import { GENESIS_STATE, type Guardrails, type SpendState, TyphoonError, hasUsdcLimits, isFairExchange, typhoonErrorFrom } from "./guardrails.ts";
import { type Contact, decryptContacts, resolveRecipient } from "./contacts.ts";
import { type Limits, checkPayment, paidBy, recipientUsdcLimit, checkProtocolUse, computeLimits, decryptGuardrails, decryptSpendState } from "./limits.ts";
import { type Collect, type ShadowCall, shadowInvokeData } from "./shadow.ts";
import { TyphoonAgentSigner } from "./signer.ts";
import { TransactionUnconfirmedError, confirmTransaction, poolFeeApproval } from "./submitter.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));
const hex = (x: bigint): string => num.toHex(x);

export interface TyphoonAgentConfig {
  provider: RpcProvider;
  registry: BigNumberish;
  vault: BigNumberish;
  pool: BigNumberish;
  /** The vault's STRK20 viewing key (the owner hands it to the agent at setup). */
  viewingKey: BigNumberish;
  agentPrivateKey: BigNumberish;
  /** e.g. "SN_SEPOLIA" / "SN_MAIN". */
  chainId: string;
}

/** A payment: a private transfer, or a withdrawal to a public address. */
export interface PaymentIntent {
  kind: "transfer" | "withdraw";
  token: BigNumberish;
  amount: bigint;
  /** Private recipient (transfer) or public address (withdraw). */
  recipient: BigNumberish;
}

/**
 * A contract interaction: `amountIn` of `tokenIn` goes from the vault's notes to a DeFi
 * protocol's STRK20 adapter, which must pay back at least `minOut` of `tokenOut` into an open note
 * of the vault, in the same transaction (./protocols.ts builds these for the known protocols).
 */
export interface InteractionIntent {
  kind: "interact";
  /** The protocol's STRK20 adapter. The owner must have allowed it. */
  adapter: BigNumberish;
  tokenIn: BigNumberish;
  amountIn: bigint;
  tokenOut: BigNumberish;
  /** The least of `tokenOut` the vault accepts back; the settle reverts below it. */
  minOut: bigint;
  /** The adapter's `privacy_invoke` calldata, given the id of the vault's open note for the output. */
  calldata: (noteId: bigint) => bigint[];
}

/**
 * A bridge out of the vault (Privacy Bridge, ./protocols.ts `bridgeOut`): `amount` of `token`
 * burned on Starknet and minted to `mintRecipient` on the chain of CCTP domain
 * `destinationDomain`, less Circle's fees (at most `maxFee`). `execute` reserves it, under the
 * guardrails (withdrawals allowed, the recipient listed, the amount counted); `release` sends it.
 */
export interface BridgeOutIntent {
  kind: "bridge-out";
  /** The bridge's outbound adapter. The owner must have allowed it. */
  adapter: BigNumberish;
  token: BigNumberish;
  amount: bigint;
  mintRecipient: bigint;
  maxFee: bigint;
  minFinalityThreshold: bigint;
  destinationDomain: bigint;
}

/**
 * Funding of the vault's own shadow account (./shadow.ts) for app `dappName` and `nonce`: `amount`
 * of `token` leaves the vault's notes for it, counted against the limits like a payment. Nothing
 * comes back in this transaction.
 */
export interface ShadowFundIntent {
  kind: "shadow-fund";
  /** StarkWare's shadow account contract. The owner must have allowed it (Shadow Accounts). */
  anonymizer: BigNumberish;
  /** The app name, as a felt (`appNameFelt`). */
  dappName: bigint;
  nonce: bigint;
  token: BigNumberish;
  amount: bigint;
}

export type Intent = PaymentIntent | InteractionIntent | BridgeOutIntent | ShadowFundIntent;

/**
 * A use of the vault's shadow account (./shadow.ts): it makes `calls`, then pays each of `collect`
 * back into a note of the vault's. Nothing leaves the vault's notes.
 */
export interface ShadowCallIntent {
  kind: "shadow-call";
  /** StarkWare's shadow account contract. The owner must have allowed it (Shadow Accounts). */
  anonymizer: BigNumberish;
  dappName: bigint;
  nonce: bigint;
  calls: ShadowCall[];
  /** The tokens to bring back, at most one entry per token; none for calls that bring nothing back. */
  collect: Collect[];
}

/**
 * A call that only brings value in (./protocols.ts `bridgeInClaim`): `protocol`'s
 * `privacy_compute(identity key, ...computeData)` then `privacy_invoke_with_computation(result,
 * ...invokeData(noteId))`, which pays `token` into the vault's open note `noteId`.
 */
export interface InflowIntent {
  kind: "inflow";
  /** The protocol called. The owner must have allowed it. */
  protocol: BigNumberish;
  token: BigNumberish;
  computeData: bigint[];
  invokeData: (noteId: bigint) => bigint[];
}

/** A note of the vault's reserved for a bridge out's burn, and the burn: what `release` needs. */
export interface Reservation {
  noteId: bigint;
  bridge: BridgeOut;
}

/** The open-note id the declaration names before the STRK20 SDK has created the note. */
const NOTE_ID_PENDING = 0n;

export interface VaultStatus {
  vault: bigint;
  owner: bigint;
  provingBlock: bigint;
  paused: boolean;
  /** Whether Typhoon's registry admin has stopped every agent payment (emergency brake). */
  agentsPaused: boolean;
  /** Whether this agent's key is the one the vault accepts. */
  agentActive: boolean;
  /** Whether the owner has set guardrails (`limits()` decrypts them). */
  guardrailsSet: boolean;
  /** Agent transactions settled so far = next free spend-record slot. */
  agentTransactions: bigint;
}

export interface Plan {
  status: VaultStatus;
  payment: GuardedPayment;
  /**
   * The STRK20 `computeAndInvoke` details that send the declaration to the derive. For an
   * interaction its calldata names the open note only once the STRK20 SDK created it: `execute`
   * declares it again then, identical but for that id.
   */
  declaration: Declaration;
}

type Declaration = { contractAddress: string; computeAdditionalData: string[]; invokeAdditionalData: string[] };

/** What the STRK20 SDK hands a `computeAndInvoke` builder: the open notes this batch creates. */
interface InvokeBuilderArgs {
  openNotes: { noteId: BigNumberish; token: BigNumberish }[];
}

// Minimal structural view of the STRK20 SDK (`@starkware-libs/starknet-privacy-sdk`), so this
// package type-checks without it and works with any version exposing the same builder.
/** A note of the vault's, as the STRK20 SDK's discovery returns it. */
export interface Strk20Note {
  id: BigNumberish;
  amount: bigint;
  open?: boolean;
}
export interface Strk20TokenOps {
  inputs(...notes: Strk20Note[]): Strk20TokenOps;
  /** `amount` is the SDK's `Open` marker for an open note (filled by the invoke). */
  transfer(...outputs: { recipient: BigNumberish; amount: bigint | symbol }[]): Strk20TokenOps;
  withdraw(...outputs: { recipient: BigNumberish; amount: bigint }[]): Strk20TokenOps;
}
export interface Strk20Builder {
  with(token: BigNumberish, ops: (t: Strk20TokenOps) => void): Strk20Builder;
  computeAndInvoke(cb: (args: InvokeBuilderArgs) => Declaration): Strk20Builder;
  invoke(cb: (args: InvokeBuilderArgs) => { contractAddress: string; calldata: string[] }): Strk20Builder;
  surplusTo(recipient: BigNumberish): Strk20Builder;
  execute(options?: Record<string, unknown>): Promise<{
    callAndProof: { call: Call; proof: { data: unknown; proofFacts: unknown } };
  }>;
}
export interface PrivateTransfersLike {
  build(options?: Record<string, unknown>): Strk20Builder;
  discoverNotes?(params?: { tokens?: bigint[]; blockIdentifier?: BlockIdentifier }): Promise<{
    notes: { get(token: bigint): Strk20Note[] | undefined };
  }>;
}
/** Any starknet.js account (pays the settle transaction's fee; learns nothing about the vault). */
export interface SubmitterLike {
  execute(call: Call | Call[], details?: Record<string, unknown>): Promise<{ transaction_hash: string }>;
}

export class TyphoonAgent {
  readonly reader: TyphoonReader;
  readonly signer: TyphoonAgentSigner;
  readonly vault: bigint;
  private readonly registry: bigint;
  private readonly pool: bigint;
  private readonly viewingKey: bigint;

  private readonly cfg: TyphoonAgentConfig;

  constructor(cfg: TyphoonAgentConfig) {
    this.cfg = cfg;
    this.vault = big(cfg.vault);
    this.registry = big(cfg.registry);
    this.pool = big(cfg.pool);
    this.viewingKey = big(cfg.viewingKey);
    this.reader = new TyphoonReader(cfg.provider, cfg.registry);
    this.signer = new TyphoonAgentSigner({
      agentPrivateKey: cfg.agentPrivateKey,
      vault: cfg.vault,
      pool: cfg.pool,
      chainId: cfg.chainId,
    });
  }

  /** The proving block STRK20's sequencer will accept: latest - 10. */
  async provingBlock(): Promise<bigint> {
    return BigInt(await this.cfg.provider.getBlockNumber()) - BigInt(PROVING_BLOCK_LAG);
  }

  /** Next free slot of the vault's spend record. Only checks which slots are taken. */
  async nextSlot(block?: BlockIdentifier): Promise<bigint> {
    let index = 0n;
    while (await this.reader.isSlotWritten(vaultSlotId(this.vault, this.viewingKey, this.registry, index), block)) index++;
    return index;
  }

  /**
   * The vault's status as of a proving block that already has every agent transaction settled so
   * far. A proof is made at latest - 10, so a payment sent within ten blocks of the last one would
   * otherwise pick the note that one spent and its spend-record slot, and its settle would fail
   * on-chain (the pool's write-once slot is taken). The spend record tells: when its next slot at
   * the proving block is already written at the latest block, this waits (at most `timeoutMs`)
   * until the proving block has it.
   */
  async settledStatus(timeoutMs = 10 * 60_000): Promise<VaultStatus> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.status();
      const next = vaultSlotId(this.vault, this.viewingKey, this.registry, s.agentTransactions);
      if (!(await this.reader.isSlotWritten(next, "latest"))) return s;
      if (Date.now() > deadline) {
        throw new Error(`the last agent transaction is not ${PROVING_BLOCK_LAG} blocks deep after ${timeoutMs / 1000} s`);
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    }
  }

  /** The vault's public state, as of the proving block. Nothing here comes from the guardrails. */
  async status(provingBlock?: bigint): Promise<VaultStatus> {
    const at = provingBlock ?? (await this.provingBlock());
    // A JS number is a block number to starknet.js (a bigint would be a block hash, and an object
    // like { block_number } is silently read as "latest").
    const block: BlockIdentifier = Number(at);
    const info = await this.reader.getVaultInfo(this.vault, block);
    // A vault of another deployment (say, a testnet configuration against mainnet) is refused
    // before anything is read from the registry it does not belong to.
    if (info.registry !== this.registry || info.pool !== this.pool) {
      throw new TyphoonError(
        "TY_WRONG_REGISTRY",
        `the vault's registry is ${hex(info.registry)} and pool ${hex(info.pool)}; configured: ${hex(this.registry)}, ${hex(this.pool)}`,
      );
    }
    if (derivePublicKey(this.viewingKey) !== info.viewingPublicKey) throw new TyphoonError("TY_VIEWING_KEY_MISMATCH");
    return {
      vault: this.vault,
      owner: info.owner,
      provingBlock: at,
      paused: info.paused,
      agentsPaused: await this.reader.areAgentsPaused(block),
      agentActive: info.agentPublicKey !== 0n && info.agentPublicKey === big(await this.signer.getPubKey()),
      guardrailsSet: (await this.reader.getGuardrailsVersion(this.vault, block)) !== 0n,
      agentTransactions: await this.nextSlot(block),
    };
  }

  /**
   * What this agent may still do, as of the proving block of its next payment: the owner's
   * guardrails, decrypted with the vault's viewing key, applied to the vault's latest spend record
   * with the derive's rules. It only informs: the proof of each payment still decides.
   */
  async limits(status?: VaultStatus): Promise<Limits> {
    const s = status ?? (await this.status());
    const { policy, state } = await this.readGuardrails(s);
    let contacts: Contact[] = [];
    try {
      contacts = await this.readContacts(s, policy);
    } catch {
      // Names only help the agent read its owner; the limits stand without them.
    }
    return {
      ...computeLimits(policy, state, {
        block: s.provingBlock,
        paused: s.paused,
        agentActive: s.agentActive,
        agentsPaused: s.agentsPaused,
      }),
      contacts,
    };
  }

  /**
   * The names the owner gave the recipients it lets the agent pay ("john" → 0x…), decrypted with the
   * viewing key. Only names of addresses in the guardrails' allowlist are returned.
   */
  async contacts(status?: VaultStatus): Promise<Contact[]> {
    const s = status ?? (await this.status());
    return this.readContacts(s, (await this.readGuardrails(s)).policy);
  }

  /** The address `to` means: a hex address, or the name of an allowed recipient (`resolveRecipient`). */
  async resolveRecipient(to: string, status?: VaultStatus): Promise<{ address: bigint; name?: string }> {
    if (/^0x[0-9a-fA-F]+$/.test(to.trim())) return { address: BigInt(to.trim()) };
    return resolveRecipient(to, await this.contacts(status));
  }

  private async readContacts(s: VaultStatus, policy: Guardrails): Promise<Contact[]> {
    const block: BlockIdentifier = Number(s.provingBlock);
    const [encrypted, contacts] = await Promise.all([
      this.reader.getEncryptedGuardrails(this.vault, block),
      this.reader.getContacts(this.vault, block),
    ]);
    return decryptContacts({ viewingKey: this.viewingKey, encrypted, contacts, recipients: policy.recipients });
  }

  /**
   * Runs the guardrails derive's checks on a planned payment, locally, before anything is proven:
   * a payment the guardrails refuse throws the `TyphoonError` the proof would fail with. The
   * derive runs at the proving block: the SNIP-36 virtual OS gives the transaction the base
   * block's info (`get_block_number()` is the proving block), so this checks at that block.
   */
  async checkGuardrails(plan: Plan): Promise<{ refreshPrices: bigint[] }> {
    const { policy, state } = await this.readGuardrails(plan.status);
    // Tokens without a rule of their own, under the limits for all tokens: price them as the
    // derive will, at the proving block, so a payment over the USDC limits (or of a token that
    // cannot be priced) is refused before anything is proven.
    let usdcValues: { token: bigint; amount: bigint }[] | undefined;
    const refreshPrices: bigint[] = [];
    // A recipient with a limit of its own: every token of the payment is priced, as the derive does.
    const recipientLimited = recipientUsdcLimit(policy, paidBy(plan.payment)) !== undefined;
    if (hasUsdcLimits(policy) || recipientLimited) {
      usdcValues = [];
      const totals = new Map<bigint, bigint>();
      for (const o of plan.payment.outflows) totals.set(o.token, (totals.get(o.token) ?? 0n) + o.amount);
      for (const [token, amount] of totals) {
        if (!recipientLimited && policy.tokenRules.some((r) => r.token === token)) continue;
        const priced = await this.reader.usdcValueOf(token, amount, Number(plan.status.provingBlock));
        if (priced.needsRefresh) refreshPrices.push(token);
        usdcValues.push({ token, amount: priced.value });
      }
    }
    checkPayment(policy, state, plan.status.provingBlock, { ...plan.payment, ...(usdcValues ? { usdcValues } : {}) });
    // A shadow account's funding: only on an anonymizer Typhoon enabled (whose calls it checks).
    const funding = plan.payment.fundShadow;
    if (funding && !(await this.reader.getShadowAnonymizer(funding.anonymizer, Number(plan.status.provingBlock))).enabled) {
      throw new TyphoonError("TY_SHADOW_NOT_ENABLED", hex(funding.anonymizer));
    }
    // A contract interaction: what comes back must be worth what goes in, less 5%, at the prices
    // the registry kept (`is_fair_exchange` in the derive). Both tokens are priced, rule or not.
    const interaction = plan.payment.interaction;
    if (interaction) {
      const block = Number(plan.status.provingBlock);
      const [priceIn, priceOut] = await Promise.all([
        this.reader.priceOf(interaction.tokenIn, block),
        this.reader.priceOf(interaction.tokenOut, block),
      ]);
      if (priceIn.needsRefresh) refreshPrices.push(interaction.tokenIn);
      if (priceOut.needsRefresh) refreshPrices.push(interaction.tokenOut);
      if (!isFairExchange(interaction.amountIn, priceIn.priceX128, interaction.minOut, priceOut.priceX128)) {
        throw new TyphoonError("TY_MIN_OUT_TOO_LOW", `at least ${interaction.minOut} back for ${interaction.amountIn}`);
      }
    }
    return { refreshPrices: [...new Set(refreshPrices)] };
  }


  /**
   * Refuses, before anything is built or proven, a use of `protocol` the guardrails would refuse:
   * the owner does not list it, or the agent's authorization expired.
   */
  async checkProtocol(protocol: BigNumberish, status?: VaultStatus): Promise<void> {
    const s = status ?? (await this.status());
    this.assertAgentMayAct(s);
    const { policy } = await this.readGuardrails(s);
    checkProtocolUse(policy, s.provingBlock, big(protocol));
  }

  /** The owner's guardrails and the vault's latest spend record, decrypted at the proving block. */
  private async readGuardrails(s: VaultStatus): Promise<{ policy: Guardrails; state: SpendState }> {
    if (!s.guardrailsSet) throw new TyphoonError("TY_GUARDRAILS_UNSET");
    const block: BlockIdentifier = Number(s.provingBlock);
    const policy = decryptGuardrails({
      owner: s.owner,
      viewingKey: this.viewingKey,
      encrypted: await this.reader.getEncryptedGuardrails(this.vault, block),
    });
    let state = GENESIS_STATE;
    if (s.agentTransactions > 0n) {
      // The derive reads the record of the previous slot; so does this.
      const identityKey = computeIdentityKey(this.vault, this.viewingKey, this.registry);
      const index = s.agentTransactions - 1n;
      state = decryptSpendState(identityKey, index, await this.reader.getStateSlot(stateSlotId(identityKey, index), block));
    }
    return { policy, state };
  }

  /**
   * Declares the payment or the contract interaction. Whether the guardrails allow it is decided
   * inside the proof.
   */
  plan(status: VaultStatus, intent: Intent): Plan {
    this.assertAgentMayAct(status);
    const common = { vault: this.vault, viewingKey: this.viewingKey, index: status.agentTransactions, salt: randomFelt() };
    let payment: GuardedPayment;
    if (intent.kind === "bridge-out") {
      if (intent.amount <= 0n) throw new Error("amount must be positive");
      if (intent.maxFee >= intent.amount) throw new Error("the most Circle may keep must be below the amount");
      const bridgeOut = this.bridgeOutOf(intent, NOTE_ID_PENDING);
      payment = { ...common, outflows: [{ token: bridgeOut.token, amount: bridgeOut.amount }], recipients: [], withdraws: false, bridgeOut };
    } else if (intent.kind === "shadow-fund") {
      if (intent.amount <= 0n) throw new Error("amount must be positive");
      const fundShadow = this.shadowFundingOf(intent);
      payment = { ...common, outflows: [{ token: fundShadow.token, amount: fundShadow.amount }], recipients: [], withdraws: false, fundShadow };
    } else if (intent.kind === "interact") {
      if (intent.amountIn <= 0n) throw new Error("amountIn must be positive");
      if (intent.minOut <= 0n) throw new Error("minOut must be positive: the least the vault accepts back");
      const interaction = this.interactionOf(intent, NOTE_ID_PENDING);
      if (interaction.adapter === this.vault) throw new Error("the adapter cannot be the vault");
      payment = {
        ...common,
        outflows: [{ token: interaction.tokenIn, amount: interaction.amountIn }],
        recipients: [],
        withdraws: false,
        interaction,
      };
    } else {
      if (intent.amount <= 0n) throw new Error("amount must be positive");
      const token = big(intent.token);
      const recipient = big(intent.recipient);
      const outgoing = recipient !== this.vault;
      payment = {
        ...common,
        outflows: outgoing ? [{ token, amount: intent.amount }] : [],
        recipients: outgoing ? [recipient] : [],
        withdraws: outgoing && intent.kind === "withdraw",
      };
    }
    return { status, payment, declaration: this.declarePayment(payment) };
  }

  private bridgeOutOf(intent: BridgeOutIntent, noteId: bigint): BridgeOut {
    return {
      adapter: big(intent.adapter),
      token: big(intent.token),
      amount: intent.amount,
      mintRecipient: intent.mintRecipient,
      maxFee: intent.maxFee,
      minFinalityThreshold: intent.minFinalityThreshold,
      destinationDomain: intent.destinationDomain,
      noteId,
    };
  }

  /** The funding of the vault's own shadow account the intent names: the account, recomputed here as the derive does. */
  private shadowFundingOf(intent: ShadowFundIntent): ShadowFunding {
    const anonymizer = big(intent.anonymizer);
    return {
      anonymizer,
      dappName: intent.dappName,
      nonce: intent.nonce,
      account: shadowAccountAddress(this.vault, this.viewingKey, anonymizer, intent.dappName, intent.nonce),
      token: big(intent.token),
      amount: intent.amount,
    };
  }

  private interactionOf(intent: InteractionIntent, noteId: bigint): ContractInteraction {
    return {
      adapter: big(intent.adapter),
      calldata: intent.calldata(noteId).map(big),
      tokenIn: big(intent.tokenIn),
      amountIn: intent.amountIn,
      tokenOut: big(intent.tokenOut),
      minOut: intent.minOut,
    };
  }

  private declarePayment(payment: GuardedPayment): Declaration {
    return {
      contractAddress: hex(this.registry),
      computeAdditionalData: encodeGuardedPayment(payment).map(hex),
      invokeAdditionalData: [],
    };
  }

  /**
   * The interaction's final declaration, once the STRK20 SDK created the vault's open note for
   * its output: the planned one, its adapter calldata naming that note.
   */
  private declareInteraction(plan: Plan, intent: InteractionIntent | BridgeOutIntent, args: InvokeBuilderArgs): Declaration {
    const noteId = onlyOpenNote(args, intent.kind === "interact" ? intent.tokenOut : intent.token);
    plan.payment =
      intent.kind === "interact"
        ? { ...plan.payment, interaction: this.interactionOf(intent, noteId) }
        : { ...plan.payment, bridgeOut: this.bridgeOutOf(intent, noteId) };
    plan.declaration = this.declarePayment(plan.payment);
    return plan.declaration;
  }

  /**
   * Declares, proves and settles one guarded payment or contract interaction, and resolves only
   * once the settle transaction succeeded on-chain. `privateTransfers` is the STRK20 SDK instance
   * created for this vault with `agent.signer` (see `createAgentPrivateTransfers`); `submitter` is
   * any funded account that sends the settle transaction and pays the pool's fee. A guardrail
   * refusal comes back as a `TyphoonError` naming the rule: from `checkGuardrails` before
   * proving, from the proof itself, or from the settle's revert. A settle that was sent but whose
   * result could not be read comes back as a `TransactionUnconfirmedError` carrying its hash: it
   * may still go through, so it must not be paid again blindly. `status`, if given, fixes the
   * proving block (the one the discovery provider reads the pool at, so the SDK never picks a
   * note the proof cannot see yet). An interaction needs `open`, the STRK20 SDK's `Open` marker.
   */
  async execute(
    intent: Intent,
    deps: {
      privateTransfers: PrivateTransfersLike;
      submitter: SubmitterLike;
      status?: VaultStatus;
      /** The STRK20 SDK's `Open` export: marks the vault's open note an interaction's output fills. */
      open?: symbol;
    },
  ): Promise<{ transactionHash: string; plan: Plan }> {
    let plan = this.plan(deps.status ?? (await this.settledStatus()), intent);
    // A payment the guardrails refuse stops here, before a proof is built (10-60 s saved).
    const { refreshPrices } = await this.checkGuardrails(plan);
    if (refreshPrices.length > 0) {
      // The derive prices with the Ekubo average the registry kept: have it keep the current
      // price (anyone may; the gas account pays a small fee), then prove at a block after that.
      const { transaction_hash } = await deps.submitter.execute(
        refreshPrices.map((token) => ({ contractAddress: num.toHex(this.registry), entrypoint: "refresh_price", calldata: [num.toHex(token)] })),
      );
      await confirmTransaction(this.reader.provider, transaction_hash);
      // Proofs are made at latest - 10: wait until the proving block has the kept price.
      const deadline = Date.now() + 10 * 60_000;
      for (;;) {
        plan = this.plan(await this.settledStatus(), intent);
        if ((await this.checkGuardrails(plan)).refreshPrices.length === 0) break;
        if (Date.now() > deadline) throw new TyphoonError("TY_PRICE_STALE", "the refreshed price did not reach the proving block in time");
        await new Promise((resolve) => setTimeout(resolve, 3_000));
      }
    }
    // The signer checks the actions the STRK20 SDK compiled match the declaration before signing.
    this.signer.preflight = (actions) => {
      checkAgentTransaction(this.vault, this.registry, this.viewingKey, actions);
    };
    try {
      const builder = deps.privateTransfers.build({
        autoDiscover: { notes: "refresh", channels: "refresh" },
        autoSelectNotes: "naive",
        autoSetup: true,
        provingBlockId: { block_number: Number(plan.status.provingBlock) },
      });
      if (intent.kind === "bridge-out") {
        const open = deps.open;
        if (open === undefined) throw new Error("a bridge out needs the STRK20 SDK's Open marker (deps.open)");
        // The amount goes from the vault's notes to the registry, which the settle puts back into
        // the vault's open note, reserved for the burn.
        builder
          .with(intent.token, (t) => {
            t.withdraw({ recipient: this.registry, amount: intent.amount });
            t.transfer({ recipient: this.vault, amount: open });
          })
          .computeAndInvoke((args) => this.declareInteraction(plan, intent, args));
      } else if (intent.kind === "shadow-fund") {
        // The amount goes from the vault's notes to the vault's own shadow account; nothing comes back.
        const funding = plan.payment.fundShadow as ShadowFunding;
        builder
          .with(funding.token, (t) => t.withdraw({ recipient: funding.account, amount: funding.amount }))
          .computeAndInvoke(() => plan.declaration);
      } else if (intent.kind === "interact") {
        const open = deps.open;
        if (open === undefined) throw new Error("a contract interaction needs the STRK20 SDK's Open marker (deps.open)");
        // The input goes from the vault's notes to the adapter; the output into the vault's own
        // open note, which the registry's settle fills with what the adapter paid back.
        builder
          .with(intent.tokenIn, (t) => t.withdraw({ recipient: intent.adapter, amount: intent.amountIn }))
          .with(intent.tokenOut, (t) => t.transfer({ recipient: this.vault, amount: open }))
          .computeAndInvoke((args) => this.declareInteraction(plan, intent, args));
      } else {
        builder
          .with(intent.token, (t) =>
            intent.kind === "transfer"
              ? t.transfer({ recipient: intent.recipient, amount: intent.amount })
              : t.withdraw({ recipient: intent.recipient, amount: intent.amount }),
          )
          .computeAndInvoke(() => plan.declaration);
      }
      const transactionHash = await this.submit(builder.surplusTo(this.vault), deps.submitter);
      return { transactionHash, plan };
    } catch (error) {
      if (error instanceof TransactionUnconfirmedError) throw error;
      throw typhoonErrorFrom(error) ?? error;
    } finally {
      this.signer.preflight = undefined;
    }
  }

  /** A bridge out's reservation, once `execute` settled it: what `release` spends. */
  reservationOf(plan: Plan): Reservation {
    const bridge = plan.payment.bridgeOut;
    if (!bridge || bridge.noteId === NOTE_ID_PENDING) throw new Error("not a settled bridge out");
    return { noteId: bridge.noteId, bridge };
  }

  /**
   * A bridge out's second transaction: spends the note `execute` reserved on exactly the burn it
   * reserved it for, through the bridge's adapter. It writes no spend record (the reservation
   * was counted). The proving block must be at or after the reservation's block, for the STRK20
   * SDK to find the note. Refused, before proving, if the owner since removed the protocol, the
   * recipient or withdrawals, or the agent's key expired; and if the note is no longer reserved
   * for this burn (say another payment spent it, which cancels the bridge out: the funds stay in
   * the vault).
   */
  async release(
    reservation: Reservation,
    deps: { privateTransfers: PrivateTransfersLike; submitter: SubmitterLike; status?: VaultStatus },
  ): Promise<{ transactionHash: string }> {
    const status = deps.status ?? (await this.status());
    this.assertAgentMayAct(status);
    const { bridge, noteId } = reservation;
    const { policy } = await this.readGuardrails(status);
    checkProtocolUse(policy, status.provingBlock, bridge.adapter, { mintRecipient: bridge.mintRecipient });
    const calldata = buyParamsCalldata(bridge);
    const block: BlockIdentifier = Number(status.provingBlock);
    const expected = reservationHash(this.vault, this.viewingKey, bridge.adapter, bridge.token, bridge.amount, calldata);
    if ((await this.reader.getReservation(noteId, block)) !== expected) {
      throw new TyphoonError("TY_NOT_RESERVED", "the note is not reserved for this burn (yet, at the proving block)");
    }
    const discover = deps.privateTransfers.discoverNotes;
    if (!discover) throw new Error("the STRK20 SDK instance cannot discover notes");
    const found = await discover.call(deps.privateTransfers, { tokens: [bridge.token], blockIdentifier: block });
    const note = found.notes.get(bridge.token)?.find((n) => big(n.id) === noteId);
    if (!note) throw new TyphoonError("TY_NOT_RESERVED", "the reserved note is spent, or not visible at the proving block yet");
    if (note.amount !== bridge.amount) throw new TyphoonError("TY_NOT_RESERVED", "the reserved note holds another amount");
    this.signer.preflight = async (actions) => {
      const release = checkAgentRelease(this.registry, actions);
      const spent = computeNoteId(release.note.channelKey, release.note.token, release.note.index);
      const hash = reservationHash(this.vault, this.viewingKey, release.adapter, release.token, release.amount, release.calldata);
      if (spent !== noteId || hash !== expected) throw new TyphoonError("TY_NOT_RESERVED");
    };
    try {
      const builder = deps.privateTransfers
        .build({ autoDiscover: { notes: "refresh", channels: "refresh" }, autoSetup: true, provingBlockId: { block_number: Number(status.provingBlock) } })
        .with(bridge.token, (t) => t.inputs(note).withdraw({ recipient: bridge.adapter, amount: bridge.amount }))
        .invoke(() => ({ contractAddress: hex(bridge.adapter), calldata: calldata.map(hex) }));
      return { transactionHash: await this.submit(builder, deps.submitter) };
    } catch (error) {
      if (error instanceof TransactionUnconfirmedError) throw error;
      throw typhoonErrorFrom(error) ?? error;
    } finally {
      this.signer.preflight = undefined;
    }
  }

  /**
   * Claims value into the vault through a listed protocol (a transfer bridged in): the vault's
   * open note, filled by the protocol in the same transaction. Nothing leaves the vault, so
   * nothing counts against the limits; the owner must list the protocol and the agent be active.
   */
  async claim(
    intent: InflowIntent,
    deps: { privateTransfers: PrivateTransfersLike; submitter: SubmitterLike; status?: VaultStatus; open?: symbol },
  ): Promise<{ transactionHash: string; noteId: bigint }> {
    const status = deps.status ?? (await this.settledStatus());
    this.assertAgentMayAct(status);
    const protocol = big(intent.protocol);
    const token = big(intent.token);
    const open = deps.open;
    if (open === undefined) throw new Error("a claim needs the STRK20 SDK's Open marker (deps.open)");
    const { policy } = await this.readGuardrails(status);
    checkProtocolUse(policy, status.provingBlock, protocol);
    this.signer.preflight = (actions) => {
      if (checkAgentInflow(this.vault, this.registry, actions) !== protocol) throw new TyphoonError("TY_PAYMENT_MISMATCH", "another protocol");
    };
    let noteId: bigint | undefined;
    try {
      const builder = deps.privateTransfers
        .build({ autoDiscover: { notes: "refresh", channels: "refresh" }, autoSetup: true, provingBlockId: { block_number: Number(status.provingBlock) } })
        .with(token, (t) => t.transfer({ recipient: this.vault, amount: open }))
        .computeAndInvoke((args) => {
          noteId = onlyOpenNote(args, token);
          return {
            contractAddress: hex(protocol),
            computeAdditionalData: intent.computeData.map(hex),
            invokeAdditionalData: intent.invokeData(noteId).map(hex),
          };
        });
      const transactionHash = await this.submit(builder, deps.submitter);
      return { transactionHash, noteId: noteId as bigint };
    } catch (error) {
      if (error instanceof TransactionUnconfirmedError) throw error;
      throw typhoonErrorFrom(error) ?? error;
    } finally {
      this.signer.preflight = undefined;
    }
  }

  /**
   * Uses the vault's shadow account: it makes the intent's calls, then the shadow account contract
   * pays each token of `collect` back into a new note of the vault's, in the same transaction.
   * Nothing leaves the vault's notes, so nothing counts against the limits; the owner must list
   * Shadow Accounts and the agent be active. A call that brings nothing back still spends one of
   * the vault's notes into an equal one (the pool takes no transaction that writes nothing).
   */
  async shadowCall(
    intent: ShadowCallIntent,
    deps: { privateTransfers: PrivateTransfersLike; submitter: SubmitterLike; status?: VaultStatus; open?: symbol },
  ): Promise<{ transactionHash: string; account: bigint; noteIds: bigint[] }> {
    const status = deps.status ?? (await this.settledStatus());
    this.assertAgentMayAct(status);
    const anonymizer = big(intent.anonymizer);
    const tokens = intent.collect.map((c) => big(c.token));
    if (new Set(tokens).size !== tokens.length) throw new Error("bring each token back once");
    if (intent.calls.length === 0 && intent.collect.length === 0) throw new Error("nothing to do: no calls and nothing to bring back");
    const { policy } = await this.readGuardrails(status);
    checkProtocolUse(policy, status.provingBlock, anonymizer);
    const account = shadowAccountAddress(this.vault, this.viewingKey, anonymizer, intent.dappName, intent.nonce);
    const open = deps.open;
    if (intent.collect.length > 0 && open === undefined) throw new Error("bringing tokens back needs the STRK20 SDK's Open marker (deps.open)");
    const block: BlockIdentifier = Number(status.provingBlock);
    // Nothing to bring back: one note of the vault's, spent into an equal one, is what the
    // transaction writes. Any token the owner set a rule for will do.
    let note: { token: bigint; note: Strk20Note } | undefined;
    if (intent.collect.length === 0) {
      const discover = deps.privateTransfers.discoverNotes;
      if (!discover) throw new Error("the STRK20 SDK instance cannot discover notes");
      const ruled = policy.tokenRules.map((r) => r.token);
      const found = await discover.call(deps.privateTransfers, { tokens: ruled, blockIdentifier: block });
      const usable = ruled.flatMap((token) => (found.notes.get(token) ?? []).filter((n) => n.amount > 0n).map((n) => ({ token, note: n })));
      // A note a protocol filled (an open note) last: it may be reserved for a bridge out, which
      // spending it would cancel (the funds would stay in the vault).
      note = usable.find((u) => !u.note.open) ?? usable[0];
      if (!note) throw new Error("a shadow call that brings nothing back needs a note of the vault's to write; the vault has none");
    }
    let noteIds: bigint[] = [];
    this.signer.preflight = (actions) => {
      if (checkAgentInflow(this.vault, this.registry, actions) !== anonymizer) throw new TyphoonError("TY_PAYMENT_MISMATCH", "another protocol");
    };
    try {
      const builder = deps.privateTransfers.build({
        autoDiscover: { notes: "refresh", channels: "refresh" },
        autoSetup: true,
        provingBlockId: { block_number: Number(status.provingBlock) },
      });
      if (note) {
        const { token, note: input } = note;
        builder.with(token, (t) => t.inputs(input).transfer({ recipient: this.vault, amount: input.amount }));
      }
      for (const c of intent.collect) builder.with(c.token, (t) => t.transfer({ recipient: this.vault, amount: open as symbol }));
      builder.computeAndInvoke((args) => {
        if (args.openNotes.length !== intent.collect.length) {
          throw new TyphoonError("TY_PAYMENT_MISMATCH", "one open note of the vault's per token brought back");
        }
        const notes = intent.collect.map((c) => {
          const matching = args.openNotes.filter((n) => big(n.token) === big(c.token));
          if (matching.length !== 1) throw new TyphoonError("TY_PAYMENT_MISMATCH", "one open note of the vault's per token brought back");
          return { noteId: big(matching[0].noteId), token: big(c.token), policy: c.policy };
        });
        noteIds = notes.map((n) => n.noteId);
        return {
          contractAddress: hex(anonymizer),
          computeAdditionalData: [intent.dappName, intent.nonce].map(hex),
          invokeAdditionalData: shadowInvokeData(intent.calls, notes).map(hex),
        };
      });
      const transactionHash = await this.submit(builder, deps.submitter);
      return { transactionHash, account, noteIds };
    } catch (error) {
      if (error instanceof TransactionUnconfirmedError) throw error;
      throw typhoonErrorFrom(error) ?? error;
    } finally {
      this.signer.preflight = undefined;
    }
  }

  private assertAgentMayAct(status: VaultStatus): void {
    if (status.agentsPaused) throw new TyphoonError("TY_AGENTS_PAUSED");
    if (status.paused) throw new TyphoonError("TY_PAUSED");
    if (!status.agentActive) throw new TyphoonError("TY_NO_AGENT");
    if (!status.guardrailsSet) throw new TyphoonError("TY_GUARDRAILS_UNSET");
  }

  /**
   * Proves the built transaction, sends it with the approval of the pool's fee (the pool takes it
   * from whoever calls `apply_actions`), and resolves once it succeeded on-chain.
   */
  private async submit(builder: Strk20Builder, submitter: SubmitterLike): Promise<string> {
    const { callAndProof } = await builder.execute();
    const fee = await getPoolFee(this.cfg.provider, this.pool);
    const calls = fee > 0n ? [poolFeeApproval(this.pool, fee), callAndProof.call] : [callAndProof.call];
    const { transaction_hash } = await submitter.execute(calls, {
      tip: 0n,
      proof: callAndProof.proof.data,
      proofFacts: callAndProof.proof.proofFacts,
    });
    // Sent is not paid: the settle can still revert (say the record slot was taken meanwhile).
    await confirmTransaction(this.reader.provider, transaction_hash);
    return transaction_hash;
  }
}

/** The one open note the STRK20 SDK created for this transaction, of `token`: its id. */
function onlyOpenNote(args: InvokeBuilderArgs, token: BigNumberish): bigint {
  const notes = args.openNotes.filter((n) => big(n.token) === big(token));
  if (args.openNotes.length !== 1 || notes.length !== 1) {
    throw new TyphoonError("TY_PAYMENT_MISMATCH", "expected exactly one open note, for what comes back into the vault");
  }
  return big(notes[0].noteId);
}

/**
 * Wires the STRK20 SDK to a Typhoon vault. Pass its `createPrivateTransfers` factory and the
 * proving / discovery providers (instances or `{ url, ... }` configs).
 */
export function createAgentPrivateTransfers<T>(
  createPrivateTransfers: (params: Record<string, unknown>) => T,
  agent: TyphoonAgent,
  params: { viewingKey: BigNumberish; pool: BigNumberish; provingProvider: unknown; discoveryProvider: unknown },
): T {
  return createPrivateTransfers({
    account: { address: hex(agent.vault), signer: agent.signer },
    viewingKeyProvider: { getViewingKey: async () => big(params.viewingKey) },
    provingProvider: params.provingProvider,
    discoveryProvider: params.discoveryProvider,
    poolContractAddress: hex(big(params.pool)),
  });
}
