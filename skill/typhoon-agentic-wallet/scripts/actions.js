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
import { computeIdentityKey, stateSlotId } from "./crypto.js";
import { TyphoonError } from "./guardrails.js";
import { U128_MAX } from "./constants.js";
const FIELDS = {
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
export function encodeClientActions(actions) {
    const out = [BigInt(actions.length)];
    for (const action of actions) {
        const [index, fields] = FIELDS[action.type];
        out.push(BigInt(index));
        const record = action;
        for (const field of fields) {
            if (field.startsWith("[")) {
                const span = record[field.slice(1)];
                out.push(BigInt(span.length), ...span);
            }
            else
                out.push(record[field]);
        }
    }
    return out;
}
/** `compile_actions` calldata: `[user, private_key, len, ...actions]`. */
export function encodeCompileCalldata(user, viewingKey, actions) {
    return [user, viewingKey, ...encodeClientActions(actions)];
}
function reader(felts) {
    let i = 0;
    const next = () => {
        if (i >= felts.length)
            throw new TyphoonError("TY_BAD_CALLDATA", "truncated");
        return felts[i++];
    };
    return { next, done: () => i === felts.length };
}
export function decodeCompileCalldata(calldata) {
    const { next, done } = reader(calldata);
    const user = next();
    const viewingKey = next();
    const count = Number(next());
    const actions = [];
    for (let a = 0; a < count; a++) {
        const variant = BY_INDEX[Number(next())];
        if (!variant)
            throw new TyphoonError("TY_BAD_CALLDATA", "unknown action variant");
        const action = { type: variant.type };
        for (const field of variant.fields) {
            if (field.startsWith("[")) {
                const len = Number(next());
                action[field.slice(1)] = Array.from({ length: len }, next);
            }
            else
                action[field] = next();
        }
        actions.push(action);
    }
    if (!done())
        throw new TyphoonError("TY_BAD_CALLDATA", "trailing felts");
    return { user, viewingKey, actions };
}
const u256 = (x) => [x & ((1n << 128n) - 1n), x >> 128n];
/**
 * The outbound adapter's `privacy_invoke` calldata for a bridge out: its `BuyParams`
 * `(mint_recipient: u256, amount: u256, max_fee: u256, min_finality_threshold: u32,
 * destination_domain: u32)` — as the registry's `buy_params_calldata` builds it.
 */
export function buyParamsCalldata(b) {
    return [...u256(b.mintRecipient), ...u256(b.amount), ...u256(b.maxFee), b.minFinalityThreshold, b.destinationDomain];
}
/** Serde of `GuardedPayment`: the declaration's `compute_additional_data`. */
export function encodeGuardedPayment(p) {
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
export function decodeGuardedPayment(felts) {
    const { next, done } = reader(felts);
    const vault = next();
    const viewingKey = next();
    const index = next();
    const salt = next();
    const outflows = Array.from({ length: Number(next()) }, () => ({ token: next(), amount: next() }));
    const recipients = Array.from({ length: Number(next()) }, next);
    const withdraws = next() !== 0n;
    const option = next();
    const payment = { vault, viewingKey, index, salt, outflows, recipients, withdraws };
    if (option === 0n) {
        const variant = next();
        if (variant === 0n) {
            const adapter = next();
            const calldata = Array.from({ length: Number(next()) }, next);
            payment.interaction = { adapter, calldata, tokenIn: next(), amountIn: next(), tokenOut: next(), minOut: next() };
        }
        else if (variant === 1n) {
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
        }
        else if (variant === 2n) {
            payment.fundShadow = { anonymizer: next(), dappName: next(), nonce: next(), account: next(), token: next(), amount: next() };
        }
        else
            throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
    }
    else if (option !== 1n)
        throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
    if (!done())
        throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
    return payment;
}
/** The `ComputeAndInvoke` that sends the declaration to the guardrails derive in `registry`. */
export function declarePayment(registry, payment) {
    return {
        type: "ComputeAndInvoke",
        contractAddress: registry,
        computeAdditionalData: encodeGuardedPayment(payment),
        invokeAdditionalData: [],
    };
}
function addOutflow(outflows, token, amount) {
    const existing = outflows.find((o) => o.token === token);
    if (!existing)
        return [...outflows, { token, amount }];
    const total = existing.amount + amount;
    if (total > U128_MAX)
        throw new TyphoonError("TY_AMOUNT_OVERFLOW");
    return outflows.map((o) => (o.token === token ? { token, amount: total } : o));
}
/** Mirror of the vault's `agent_call`: the transaction's one call, and what it makes it. */
export function agentCallOf(registry, actions) {
    let found;
    for (const action of actions) {
        let call;
        if (action.type === "SetViewingKey")
            throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
        if (action.type === "ComputeAndInvoke") {
            if (action.contractAddress === registry) {
                if (action.invokeAdditionalData.length !== 0)
                    throw new TyphoonError("TY_STATE_UPDATE_MALFORMED");
                call = { kind: "guarded", payment: decodeGuardedPayment(action.computeAdditionalData) };
            }
            else
                call = { kind: "inflow", protocol: action.contractAddress };
        }
        else if (action.type === "InvokeExternal") {
            call = { kind: "release", contractAddress: action.contractAddress, calldata: action.calldata };
        }
        if (call) {
            if (found)
                throw new TyphoonError("TY_STATE_UPDATE_DUPLICATE");
            found = call;
        }
    }
    if (!found)
        throw new TyphoonError("TY_STATE_UPDATE_MISSING");
    return found;
}
/** Where a protocol use's input goes, its token and amount (the registry for a bridge out). */
function useInput(registry, p) {
    if (p?.interaction)
        return { to: p.interaction.adapter, token: p.interaction.tokenIn, amount: p.interaction.amountIn };
    if (p?.bridgeOut)
        return { to: registry, token: p.bridgeOut.token, amount: p.bridgeOut.amount };
    if (p?.fundShadow)
        return { to: p.fundShadow.account, token: p.fundShadow.token, amount: p.fundShadow.amount };
    return undefined;
}
/** The token of the vault's open note a protocol use fills. */
function useOutput(p) {
    return p?.interaction?.tokenOut ?? p?.bridgeOut?.token;
}
/**
 * What the actions do, as the vault reads them: per-token outflows, every recipient other than
 * the vault, whether anything is withdrawn — and the declaration they carry. Throws for actions
 * an agent may never take in a guarded transaction, and for a protocol use the actions do not
 * carry out exactly (one payment of its input, one open note of the vault's for its output).
 */
export function summarizeAgentActions(vault, registry, actions, fees) {
    const call = agentCallOf(registry, actions);
    if (call.kind !== "guarded")
        throw new TyphoonError("TY_ACTION_FORBIDDEN", "not a guarded transaction");
    const declaration = call.payment;
    const input = useInput(registry, declaration);
    const output = useOutput(declaration);
    let outflows = [];
    const recipients = [];
    let withdraws = false;
    let inputs = 0;
    let openNotes = 0;
    // A bridge out also prepays its release's fee.
    const owed = feesOwed(fees, declaration.bridgeOut ? 2n : 1n);
    const reach = (addr) => {
        if (!recipients.includes(addr))
            recipients.push(addr);
    };
    for (const action of actions) {
        switch (action.type) {
            case "OpenChannel":
                if (action.recipientAddr !== vault)
                    reach(action.recipientAddr);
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
                if (output === undefined || action.recipientAddr !== vault)
                    throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
                if (action.token !== output)
                    throw new TyphoonError("TY_PAYMENT_MISMATCH", "open note token");
                openNotes += 1;
                break;
            case "Withdraw":
                if (action.toAddr === vault || takeFee(owed, action))
                    break;
                if (input && action.toAddr === input.to) {
                    if (action.token !== input.token || action.amount !== input.amount) {
                        throw new TyphoonError("TY_PAYMENT_MISMATCH", "protocol input");
                    }
                    outflows = addOutflow(outflows, action.token, action.amount);
                    inputs += 1;
                }
                else {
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
    assertFeesPaid(owed);
    return { outflows, recipients, withdraws, declaration };
}
/**
 * The fee an agent transaction owes (`fees` as `getAgentFee` reads it, its `treasury` the payee:
 * the registry for a guarded transaction, which the derive makes collect it; the treasury for an
 * inflow): Typhoon's, once per transaction it stands for (`moves`: 2 for a bridge out, which prepays its
 * release). The paymaster pays the gas and the pool's fee.
 */
export function feesOwed(fees, moves = 1n) {
    if (!fees)
        return { token: 0n, treasury: 0n, typhoon: 0n };
    return { token: fees.token, treasury: fees.treasury, typhoon: fees.amount * moves };
}
/** Mirror of the vault's `take_fee`: whether this `Withdraw` pays the fee still owed, exactly. */
function takeFee(owed, action) {
    if (action.token !== owed.token || action.amount === 0n || action.toAddr !== owed.treasury || action.amount !== owed.typhoon)
        return false;
    owed.typhoon = 0n;
    return true;
}
function assertFeesPaid(owed) {
    if (owed.typhoon !== 0n)
        throw new TyphoonError("TY_FEE_NOT_PAID");
}
const sameAmounts = (a, b) => a.length === b.length && b.every((x) => a.some((y) => y.token === x.token && y.amount === x.amount));
const sameAddresses = (a, b) => a.length === b.length && b.every((x) => a.includes(x));
/**
 * Mirror of the vault's `bind_agent_payment`: refuses forbidden actions and a declaration that
 * differs from what the actions do. Says nothing about the guardrails — the derive decides those.
 */
export function checkAgentTransaction(vault, registry, viewingKey, actions, fees) {
    const actual = summarizeAgentActions(vault, registry, actions, fees);
    const declared = actual.declaration;
    const matches = declared.vault === vault &&
        declared.viewingKey === viewingKey &&
        declared.withdraws === actual.withdraws &&
        sameAmounts(declared.outflows, actual.outflows) &&
        sameAddresses(declared.recipients, actual.recipients);
    if (!matches)
        throw new TyphoonError("TY_PAYMENT_MISMATCH");
    return declared;
}
/**
 * Whether these actions open the vault's own channel, which publishes the vault's address, beside
 * anything else worth hiding. Only two transactions open it alone: the vault's registration, and a
 * guarded one that pays nobody (`TyphoonAgent.openOwnChannel`).
 */
export function opensOwnChannelBesideMore(vault, registry, actions) {
    if (!actions.some((a) => a.type === "OpenChannel" && a.recipientAddr === vault))
        return false;
    // The pool and the vault take a registration with nothing but the vault's own channels.
    if (actions.some((a) => a.type === "SetViewingKey"))
        return false;
    const call = agentCallOf(registry, actions);
    const p = call.payment;
    return call.kind !== "guarded" || p.outflows.length > 0 || p.recipients.length > 0 || p.withdraws || Boolean(p.interaction ?? p.bridgeOut ?? p.fundShadow);
}
/**
 * Mirror of the vault's `bind_inflow`: a call that only brings value in (claiming a transfer
 * bridged in). Every channel and note it creates is the vault's; it may spend the vault's notes
 * into the vault's notes, and nothing else. Returns the protocol called (the owner must list it,
 * which the vault asks the registry).
 */
export function checkAgentInflow(vault, registry, actions, fees) {
    const call = agentCallOf(registry, actions);
    if (call.kind !== "inflow")
        throw new TyphoonError("TY_ACTION_FORBIDDEN", "not an inflow");
    const owed = feesOwed(fees);
    for (const action of actions) {
        switch (action.type) {
            // The fee, and nothing else leaves.
            case "Withdraw":
                if (!takeFee(owed, action))
                    throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
                break;
            case "OpenChannel":
            case "OpenSubchannel":
            case "CreateEncNote":
            case "CreateOpenNote":
                if (action.recipientAddr !== vault)
                    throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
                break;
            case "UseNote":
            case "ComputeAndInvoke":
                break;
            default:
                throw new TyphoonError("TY_ACTION_FORBIDDEN", action.type);
        }
    }
    assertFeesPaid(owed);
    return call.protocol;
}
/**
 * Mirror of the vault's `bind_release`: a bridge out's second half spends exactly one note and
 * pays exactly it, in its token, to the called adapter. Returns what the vault then checks
 * against the registry's reservation (`reservationHash` of these).
 */
export function checkAgentRelease(registry, actions) {
    const call = agentCallOf(registry, actions);
    if (call.kind !== "release")
        throw new TyphoonError("TY_ACTION_FORBIDDEN", "not a release");
    const notes = actions.filter((a) => a.type === "UseNote");
    const payouts = actions.filter((a) => a.type === "Withdraw");
    if (actions.some((a) => a.type !== "UseNote" && a.type !== "Withdraw" && a.type !== "InvokeExternal")) {
        throw new TyphoonError("TY_ACTION_FORBIDDEN", "a release only spends the reserved note");
    }
    if (notes.length !== 1 || payouts.length !== 1)
        throw new TyphoonError("TY_ACTION_FORBIDDEN", "one note in, one payment out");
    const note = notes[0];
    const payout = payouts[0];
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
export function vaultSlotId(vault, viewingKey, registry, index) {
    return stateSlotId(computeIdentityKey(vault, viewingKey, registry), index);
}
