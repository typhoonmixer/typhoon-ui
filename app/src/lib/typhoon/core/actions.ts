// STRK20 client actions as the pool's `compile_actions(user, private_key, actions)` receives them,
// the agent's declaration (`GuardedPayment`: a transfer, a contract interaction with a DeFi
// protocol's STRK20 adapter, or a bridge out's reservation), and the structural checks the vault
// runs on an agent transaction of each kind (guarded, inflow, release). Nothing here knows or
// evaluates the guardrails.
//
// Serde layout of `privacy::actions::ClientAction` (variant index, then fields in order):
//   0 SetViewingKey  { random }
//   1 OpenChannel    { recipient_addr, index, random, salt }
//   2 OpenSubchannel { recipient_addr, recipient_public_key, channel_key, index, token, salt }
//   3 CreateEncNote  { recipient_addr, recipient_public_key, token, amount, index, salt }
//   4 CreateOpenNote { recipient_addr, recipient_public_key, token, index, random }
//   5 Deposit        { token, amount }
//   6 UseNote        { channel_key, token, index }
//   7 Withdraw       { to_addr, token, amount, random }
//   8 InvokeExternal { contract_address, calldata: Span }
//   9 ComputeAndInvoke { contract_address, compute_additional_data: Span, invoke_additional_data: Span }

import { computeIdentityKey, stateSlotId } from "./crypto.ts";
import { type TokenAmount, TyphoonError } from "./guardrails.ts";
import { U128_MAX } from "./constants.ts";

export type ClientAction =
  | { type: "SetViewingKey"; random: bigint }
  | { type: "OpenChannel"; recipientAddr: bigint; index: bigint; random: bigint; salt: bigint }
  | {
      type: "OpenSubchannel";
      recipientAddr: bigint;
      recipientPublicKey: bigint;
      channelKey: bigint;
      index: bigint;
      token: bigint;
      salt: bigint;
    }
  | {
      type: "CreateEncNote";
      recipientAddr: bigint;
      recipientPublicKey: bigint;
      token: bigint;
      amount: bigint;
      index: bigint;
      salt: bigint;
    }
  | {
      type: "CreateOpenNote";
      recipientAddr: bigint;
      recipientPublicKey: bigint;
      token: bigint;
      index: bigint;
      random: bigint;
    }
  | { type: "Deposit"; token: bigint; amount: bigint }
  | { type: "UseNote"; channelKey: bigint; token: bigint; index: bigint }
  | { type: "Withdraw"; toAddr: bigint; token: bigint; amount: bigint; random: bigint }
  | { type: "InvokeExternal"; contractAddress: bigint; calldata: bigint[] }
  | {
      type: "ComputeAndInvoke";
      contractAddress: bigint;
      computeAdditionalData: bigint[];
      invokeAdditionalData: bigint[];
    };

const FIELDS: Record<ClientAction["type"], [number, string[]]> = {
  SetViewingKey: [0, ["random"]],
  OpenChannel: [1, ["recipientAddr", "index", "random", "salt"]],
  OpenSubchannel: [2, ["recipientAddr", "recipientPublicKey", "channelKey", "index", "token", "salt"]],
  CreateEncNote: [3, ["recipientAddr", "recipientPublicKey", "token", "amount", "index", "salt"]],
  CreateOpenNote: [4, ["recipientAddr", "recipientPublicKey", "token", "index", "random"]],
  Deposit: [5, ["token", "amount"]],
  UseNote: [6, ["channelKey", "token", "index"]],
  Withdraw: [7, ["toAddr", "token", "amount", "random"]],
  InvokeExternal: [8, ["contractAddress", "[calldata"]],
  ComputeAndInvoke: [9, ["contractAddress", "[computeAdditionalData", "[invokeAdditionalData"]],
};
const BY_INDEX = Object.entries(FIELDS).map(([type, [, fields]]) => ({ type, fields }));

export function encodeClientActions(actions: ClientAction[]): bigint[] {
  const out: bigint[] = [BigInt(actions.length)];
  for (const action of actions) {
    const [index, fields] = FIELDS[action.type];
    out.push(BigInt(index));
    const record = action as unknown as Record<string, bigint | bigint[]>;
    for (const field of fields) {
      if (field.startsWith("[")) {
        const span = record[field.slice(1)] as bigint[];
        out.push(BigInt(span.length), ...span);
      } else out.push(record[field] as bigint);
    }
  }
  return out;
}

/** `compile_actions` calldata: `[user, private_key, len, ...actions]`. */
export function encodeCompileCalldata(user: bigint, viewingKey: bigint, actions: ClientAction[]): bigint[] {
  return [user, viewingKey, ...encodeClientActions(actions)];
}

function reader(felts: bigint[]) {
  let i = 0;
  const next = (): bigint => {
    if (i >= felts.length) throw new TyphoonError("TY_BAD_CALLDATA", "truncated");
    return felts[i++];
  };
  return { next, done: () => i === felts.length };
}

export function decodeCompileCalldata(calldata: bigint[]): {
  user: bigint;
  viewingKey: bigint;
  actions: ClientAction[];
} {
  const { next, done } = reader(calldata);
  const user = next();
  const viewingKey = next();
  const count = Number(next());
  const actions: ClientAction[] = [];
  for (let a = 0; a < count; a++) {
    const variant = BY_INDEX[Number(next())];
    if (!variant) throw new TyphoonError("TY_BAD_CALLDATA", "unknown action variant");
    const action: Record<string, unknown> = { type: variant.type };
    for (const field of variant.fields) {
      if (field.startsWith("[")) {
        const len = Number(next());
        action[field.slice(1)] = Array.from({ length: len }, next);
      } else action[field] = next();
    }
    actions.push(action as ClientAction);
  }
  if (!done()) throw new TyphoonError("TY_BAD_CALLDATA", "trailing felts");
  return { user, viewingKey, actions };
}

// ── The payment declaration ───────────────────────────────────────────────────────────────

/**
 * Mirror of `interfaces::ContractInteraction`: a call to a DeFi protocol's STRK20 adapter that the
 * registry makes while it settles the transaction. The vault's notes pay `amountIn` of `tokenIn`
 * to `adapter`; the adapter's `privacy_invoke(calldata)` must pay back at least `minOut` of
 * `tokenOut`, which goes into the vault's own open note.
 */
export interface ContractInteraction {
  adapter: bigint;
  /** The adapter's `privacy_invoke` calldata (protocol-specific; it names the vault's open note). */
  calldata: bigint[];
  tokenIn: bigint;
  amountIn: bigint;
  tokenOut: bigint;
  minOut: bigint;
}

/**
 * Mirror of `interfaces::BridgeOut`: the first of a bridge out's two transactions, through the
 * Privacy Bridge's outbound adapter (only the pool may call it). The vault's notes pay `amount`
 * of `token` to the registry and the transaction creates an open note of the vault's (`noteId`);
 * the settle puts the amount back into that note, reserved for exactly this burn. The agent's next
 * transaction (the release) spends that note on that burn and nothing else.
 */
export interface BridgeOut {
  adapter: bigint;
  /** The token the adapter burns (USDC). */
  token: bigint;
  amount: bigint;
  /** Who receives it on the destination chain (CCTP's `mint_recipient`: an EVM address). */
  mintRecipient: bigint;
  /** The most Circle may keep as fees (CCTP's `max_fee`), below `amount`. */
  maxFee: bigint;
  minFinalityThreshold: bigint;
  /** The destination chain's CCTP domain. */
  destinationDomain: bigint;
  /** The vault's open note this transaction creates for the reserved funds. */
  noteId: bigint;
}

/**
 * Mirror of `interfaces::ShadowFunding`: pays `amount` of `token` to the vault's own shadow account
 * (StarkWare's Shadow Accounts) for `anonymizer`, `dappName` and `nonce`; the derive recomputes
 * `account` from the vault's identity and counts the amount. Nothing comes back in this
 * transaction: the agent later uses the account, and collects from it, through the anonymizer.
 */
export interface ShadowFunding {
  anonymizer: bigint;
  dappName: bigint;
  nonce: bigint;
  account: bigint;
  token: bigint;
  amount: bigint;
}

/** Mirror of `interfaces::GuardedPayment`: what an agent transaction declares it does. */
export interface GuardedPayment {
  vault: bigint;
  /** The vault's viewing key — a private input of the proof, with which the derive decrypts. */
  viewingKey: bigint;
  /** Next free slot of the vault's spend record. */
  index: bigint;
  salt: bigint;
  /** Per token, the total leaving the vault. A protocol use's input is part of it. */
  outflows: TokenAmount[];
  /** Every address other than the vault the transaction reaches (an adapter is not one). */
  recipients: bigint[];
  withdraws: boolean;
  /** A contract interaction's protocol call (`Interaction::Call`). */
  interaction?: ContractInteraction;
  /** A bridge out's reservation (`Interaction::BridgeOut`). */
  bridgeOut?: BridgeOut;
  /** A shadow account's funding (`Interaction::FundShadow`). At most one of the three. */
  fundShadow?: ShadowFunding;
}

const u256 = (x: bigint): bigint[] => [x & ((1n << 128n) - 1n), x >> 128n];

/**
 * The outbound adapter's `privacy_invoke` calldata for a bridge out: its `BuyParams`
 * `(mint_recipient: u256, amount: u256, max_fee: u256, min_finality_threshold: u32,
 * destination_domain: u32)` — as the registry's `buy_params_calldata` builds it.
 */
export function buyParamsCalldata(b: BridgeOut): bigint[] {
  return [...u256(b.mintRecipient), ...u256(b.amount), ...u256(b.maxFee), b.minFinalityThreshold, b.destinationDomain];
}

/** Serde of `GuardedPayment`: the declaration's `compute_additional_data`. */
export function encodeGuardedPayment(p: GuardedPayment): bigint[] {
  if ([p.interaction, p.bridgeOut, p.fundShadow].filter(Boolean).length > 1) {
    throw new TyphoonError("TY_STATE_UPDATE_MALFORMED", "one protocol use per transaction");
  }
  const i = p.interaction;
  const b = p.bridgeOut;
  const f = p.fundShadow;
  // Option<Interaction>: Some = [0, variant, ...value], None = [1]. Call = 0, BridgeOut = 1,
  // FundShadow = 2.
  const use = i
    ? [0n, 0n, i.adapter, BigInt(i.calldata.length), ...i.calldata, i.tokenIn, i.amountIn, i.tokenOut, i.minOut]
    : b
      ? [0n, 1n, b.adapter, b.token, b.amount, ...u256(b.mintRecipient), ...u256(b.maxFee), b.minFinalityThreshold, b.destinationDomain, b.noteId]
      : f
        ? [0n, 2n, f.anonymizer, f.dappName, f.nonce, f.account, f.token, f.amount]
        : [1n];
  return [
    p.vault,
    p.viewingKey,
    p.index,
    p.salt,
    BigInt(p.outflows.length),
    ...p.outflows.flatMap((o) => [o.token, o.amount]),
    BigInt(p.recipients.length),
    ...p.recipients,
    p.withdraws ? 1n : 0n,
    ...use,
  ];
}

export function decodeGuardedPayment(felts: bigint[]): GuardedPayment {
  const { next, done } = reader(felts);
  const vault = next();
  const viewingKey = next();
  const index = next();
  const salt = next();
  const outflows = Array.from({ length: Number(next()) }, () => ({ token: next(), amount: next() }));
  const recipients = Array.from({ length: Number(next()) }, next);
  const withdraws = next() !== 0n;
  const option = next();
  const payment: GuardedPayment = { vault, viewingKey, index, salt, outflows, recipients, withdraws };
  if (option === 0n) {
    const variant = next();
    if (variant === 0n) {
      const adapter = next();
      const calldata = Array.from({ length: Number(next()) }, next);
      payment.interaction = { adapter, calldata, tokenIn: next(), amountIn: next(), tokenOut: next(), minOut: next() };
    } else if (variant === 1n) {
      const adapter = next();
      const token = next();
      const amount = next();
      const mintRecipient = next() + (next() << 128n);
      const maxFee = next() + (next() << 128n);
      payment.bridgeOut = {
        adapter,
        token,
        amount,
        mintRecipient,
        maxFee,
        minFinalityThreshold: next(),
        destinationDomain: next(),
        noteId: next(),
      };
    } else if (variant === 2n) {
      payment.fundShadow = { anonymizer: next(), dappName: next(), nonce: next(), account: next(), token: next(), amount: next() };
    } else throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
  } else if (option !== 1n) throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
  if (!done()) throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
  return payment;
}

/** The `ComputeAndInvoke` that sends the declaration to the guardrails derive in `registry`. */
export function declarePayment(registry: bigint, payment: GuardedPayment): ClientAction {
  return {
    type: "ComputeAndInvoke",
    contractAddress: registry,
    computeAdditionalData: encodeGuardedPayment(payment),
    invokeAdditionalData: [],
  };
}

function addOutflow(outflows: TokenAmount[], token: bigint, amount: bigint): TokenAmount[] {
  const existing = outflows.find((o) => o.token === token);
  if (!existing) return [...outflows, { token, amount }];
  const total = existing.amount + amount;
  if (total > U128_MAX) throw new TyphoonError("TY_AMOUNT_OVERFLOW");
  return outflows.map((o) => (o.token === token ? { token, amount: total } : o));
}

/** What an agent transaction is, by its one call (STRK20 allows one per transaction). */
export type AgentCall =
  /** A `ComputeAndInvoke` on the registry: a payment or a protocol use the derive guards. */
  | { kind: "guarded"; payment: GuardedPayment }
  /** A `ComputeAndInvoke` on another contract: a protocol use that only brings value in. */
  | { kind: "inflow"; protocol: bigint }
  /** An `InvokeExternal`: the second half of a bridge out. */
  | { kind: "release"; contractAddress: bigint; calldata: bigint[] };

/** Mirror of the vault's `agent_call`: the transaction's one call, and what it makes it. */
export function agentCallOf(registry: bigint, actions: ClientAction[]): AgentCall {
  let found: AgentCall | undefined;
  for (const action of actions) {
    let call: AgentCall | undefined;
    if (action.type === "SetViewingKey") throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
    if (action.type === "ComputeAndInvoke") {
      if (action.contractAddress === registry) {
        if (action.invokeAdditionalData.length !== 0) throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
        call = { kind: "guarded", payment: decodeGuardedPayment(action.computeAdditionalData) };
      } else call = { kind: "inflow", protocol: action.contractAddress };
    } else if (action.type === "InvokeExternal") {
      call = { kind: "release", contractAddress: action.contractAddress, calldata: action.calldata };
    }
    if (call) {
      if (found) throw new TyphoonError("TY_STATE_UPDATE_DUPLICATE");
      found = call;
    }
  }
  if (!found) throw new TyphoonError("TY_STATE_UPDATE_MISSING");
  return found;
}

/** Where a protocol use's input goes, its token and amount (the registry for a bridge out). */
function interactionInputOf(registry: bigint, p?: GuardedPayment): { to: bigint; token: bigint; amount: bigint } | undefined {
  if (p?.interaction) return { to: p.interaction.adapter, token: p.interaction.tokenIn, amount: p.interaction.amountIn };
  if (p?.bridgeOut) return { to: registry, token: p.bridgeOut.token, amount: p.bridgeOut.amount };
  if (p?.fundShadow) return { to: p.fundShadow.account, token: p.fundShadow.token, amount: p.fundShadow.amount };
  return undefined;
}

/** The token of the vault's open note a protocol use fills. */
function interactionOutputOf(p?: GuardedPayment): bigint | undefined {
  return p?.interaction?.tokenOut ?? p?.bridgeOut?.token;
}

/**
 * What the actions do, as the vault reads them: per-token outflows, every recipient other than
 * the vault, whether anything is withdrawn — and the declaration they carry. Throws for actions
 * an agent may never take in a guarded transaction, and for a protocol use the actions do not
 * carry out exactly (one payment of its input, one open note of the vault's for its output).
 */
export function summarizeAgentActions(
  vault: bigint,
  registry: bigint,
  actions: ClientAction[],
): { outflows: TokenAmount[]; recipients: bigint[]; withdraws: boolean; declaration?: GuardedPayment } {
  const call = agentCallOf(registry, actions);
  if (call.kind !== "guarded") throw new TyphoonError("TY_ACTION_FORBIDDEN", "not a guarded transaction");
  const declaration = call.payment;
  const input = interactionInputOf(registry, declaration);
  const output = interactionOutputOf(declaration);
  let outflows: TokenAmount[] = [];
  const recipients: bigint[] = [];
  let withdraws = false;
  let inputs = 0;
  let openNotes = 0;
  const reach = (addr: bigint) => {
    if (!recipients.includes(addr)) recipients.push(addr);
  };
  for (const action of actions) {
    switch (action.type) {
      case "OpenChannel":
        if (action.recipientAddr !== vault) reach(action.recipientAddr);
        break;
      case "OpenSubchannel":
        if (action.recipientAddr !== vault) {
          reach(action.recipientAddr);
          outflows = addOutflow(outflows, action.token, 0n);
        }
        break;
      case "Deposit":
      case "UseNote":
        break;
      case "CreateEncNote":
        if (action.recipientAddr !== vault) {
          reach(action.recipientAddr);
          outflows = addOutflow(outflows, action.token, action.amount);
        }
        break;
      case "CreateOpenNote":
        // Only for a declared protocol use's output, and only the vault's own.
        if (output === undefined || action.recipientAddr !== vault) throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
        if (action.token !== output) throw new TyphoonError("TY_PAYMENT_MISMATCH", "open note token");
        openNotes += 1;
        break;
      case "Withdraw":
        if (action.toAddr === vault) break;
        if (input && action.toAddr === input.to) {
          if (action.token !== input.token || action.amount !== input.amount) {
            throw new TyphoonError("TY_PAYMENT_MISMATCH", "protocol input");
          }
          outflows = addOutflow(outflows, action.token, action.amount);
          inputs += 1;
        } else {
          reach(action.toAddr);
          outflows = addOutflow(outflows, action.token, action.amount);
          withdraws = true;
        }
        break;
      default:
        break;
    }
  }
  if (input && (inputs !== 1 || openNotes !== (output === undefined ? 0 : 1))) {
    throw new TyphoonError("TY_PAYMENT_MISMATCH", "protocol input or output");
  }
  return { outflows, recipients, withdraws, declaration };
}

const sameAmounts = (a: TokenAmount[], b: TokenAmount[]) =>
  a.length === b.length && b.every((x) => a.some((y) => y.token === x.token && y.amount === x.amount));
const sameAddresses = (a: bigint[], b: bigint[]) => a.length === b.length && b.every((x) => a.includes(x));

/**
 * Mirror of the vault's `bind_agent_payment`: refuses forbidden actions and a declaration that
 * differs from what the actions do. Says nothing about the guardrails — the derive decides those.
 */
export function checkAgentTransaction(
  vault: bigint,
  registry: bigint,
  viewingKey: bigint,
  actions: ClientAction[],
): GuardedPayment {
  const actual = summarizeAgentActions(vault, registry, actions);
  const declared = actual.declaration as GuardedPayment;
  const matches =
    declared.vault === vault &&
    declared.viewingKey === viewingKey &&
    declared.withdraws === actual.withdraws &&
    sameAmounts(declared.outflows, actual.outflows) &&
    sameAddresses(declared.recipients, actual.recipients);
  if (!matches) throw new TyphoonError("TY_PAYMENT_MISMATCH");
  return declared;
}

/**
 * Mirror of the vault's `bind_inflow`: a call that only brings value in (claiming a transfer
 * bridged in). Every channel and note it creates is the vault's; it may spend the vault's notes
 * into the vault's notes, and nothing else. Returns the protocol called (the owner must list it,
 * which the vault asks the registry).
 */
export function checkAgentInflow(vault: bigint, registry: bigint, actions: ClientAction[]): bigint {
  const call = agentCallOf(registry, actions);
  if (call.kind !== "inflow") throw new TyphoonError("TY_ACTION_FORBIDDEN", "not an inflow");
  for (const action of actions) {
    switch (action.type) {
      case "OpenChannel":
      case "OpenSubchannel":
      case "CreateEncNote":
      case "CreateOpenNote":
        if (action.recipientAddr !== vault) throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
        break;
      case "UseNote":
      case "ComputeAndInvoke":
        break;
      default:
        throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
    }
  }
  return call.protocol;
}

/**
 * Mirror of the vault's `bind_release`: a bridge out's second half spends exactly one note and
 * pays exactly it, in its token, to the called adapter. Returns what the vault then checks
 * against the registry's reservation (`reservationHash` of these).
 */
export function checkAgentRelease(
  registry: bigint,
  actions: ClientAction[],
): { note: { channelKey: bigint; token: bigint; index: bigint }; adapter: bigint; token: bigint; amount: bigint; calldata: bigint[] } {
  const call = agentCallOf(registry, actions);
  if (call.kind !== "release") throw new TyphoonError("TY_ACTION_FORBIDDEN", "not a release");
  const notes = actions.filter((a) => a.type === "UseNote");
  const payouts = actions.filter((a) => a.type === "Withdraw");
  if (actions.some((a) => a.type !== "UseNote" && a.type !== "Withdraw" && a.type !== "InvokeExternal")) {
    throw new TyphoonError("TY_ACTION_FORBIDDEN", "a release only spends the reserved note");
  }
  if (notes.length !== 1 || payouts.length !== 1) throw new TyphoonError("TY_ACTION_FORBIDDEN", "one note in, one payment out");
  const note = notes[0] as Extract<ClientAction, { type: "UseNote" }>;
  const payout = payouts[0] as Extract<ClientAction, { type: "Withdraw" }>;
  if (payout.toAddr !== call.contractAddress || payout.token !== note.token) {
    throw new TyphoonError("TY_ACTION_FORBIDDEN", "the note must pay the called adapter");
  }
  return {
    note: { channelKey: note.channelKey, token: note.token, index: note.index },
    adapter: call.contractAddress,
    token: payout.token,
    amount: payout.amount,
    calldata: call.calldata,
  };
}

/** Slot `index` of the vault's spend record: `h(STATE_SLOT_TAG, identity_key, index, 0)`. */
export function vaultSlotId(vault: bigint, viewingKey: bigint, registry: bigint, index: bigint): bigint {
  return stateSlotId(computeIdentityKey(vault, viewingKey, registry), index);
}
