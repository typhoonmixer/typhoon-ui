// Opening a STRK20 channel publishes its recipient's address. The vault's own channel (where its
// change goes) must therefore never be opened inside a payment: that would say which vault paid, and
// whom. `register` opens it; a vault registered without it opens it in a transaction that pays nobody.
// The agent's real signer and the STRK20 SDK, on the SDK's own mock pool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { OwnChannelMissingError, OwnChannelUnconfirmedError, TyphoonAgent } from "../typhoon-agentic-wallet/scripts/agent.js";
import { declarePayment, opensOwnChannelBesideMore } from "../typhoon-agentic-wallet/scripts/actions.js";
import { TransactionUnconfirmedError } from "../typhoon-agentic-wallet/scripts/submitter.js";
import { ContractDiscoveryProvider, MockProofInvocationFactory, MockProofProvider, Mocknet } from "../typhoon-agentic-wallet/node_modules/@starkware-libs/starknet-privacy-sdk/dist/testing/index.js";
import { PrivateTransfers } from "../typhoon-agentic-wallet/node_modules/@starkware-libs/starknet-privacy-sdk/dist/internal/private-transfers.js";
import { ProofInvocationFactory } from "../typhoon-agentic-wallet/node_modules/@starkware-libs/starknet-privacy-sdk/dist/internal/proof-invocation-factory.js";

const VAULT = 0x7a17n;
const REGISTRY = 0x5e9n;
const VIEWING_KEY = 0x2b5e_6f1a_0c3d_4e5f_6a7b_8c9d_0e1f_2a3b_4c5d_6e7f_8091n;
const hex = (x) => `0x${x.toString(16)}`;
const DISCOVER = { autoSetup: true, autoDiscover: { notes: "refresh", channels: "refresh" }, autoSelectNotes: "naive" };

/** A vault's agent on a mock pool, and every transaction it had proven, as the pool gets its actions. */
async function world() {
    const net = new Mocknet();
    const env = net.initialize();
    const token = BigInt(env.ace);
    // Typhoon's registry: the derive's rules are tested in the contracts; here it only has to answer.
    net.contracts.register({ address: REGISTRY, privacy_compute: () => [1n], privacy_invoke_with_computation: () => {} });
    const agent = new TyphoonAgent({ provider: {}, registry: REGISTRY, vault: VAULT, pool: net.poolAddress, viewingKey: VIEWING_KEY, agentPrivateKey: 0x5eedn, chainId: "SN_SEPOLIA" });
    const proven = [];
    const sent = [];
    const receipts = { status: "ok" };
    const provider = {
        waitForTransaction: async () => {
            if (receipts.status === "unknown")
                throw new Error("timeout");
            return { isSuccess: () => true };
        },
    };
    agent.reader = { provider, isNullifierSpent: async () => false };
    agent.settledStatus = async () => ({ provingBlock: 100n, agentTransactions: BigInt(sent.length), agentActive: true, agentsPaused: false, paused: false, guardrailsSet: true });
    agent.checkGuardrails = async () => ({ refreshPrices: [], refreshMarkets: [] });
    agent.feesAt = async () => ({ token, amount: 2n, treasury: 0x7ea5n });
    const mock = new MockProofInvocationFactory();
    const real = new ProofInvocationFactory();
    const wire = async () => ({
        status: await agent.settledStatus(),
        rewire: wire,
        paymaster: {
            settle: async (call) => {
                net.pool.apply_actions(call.calldata);
                sent.push(proven.at(-1));
                return hex(0xaa00n + BigInt(sent.length));
            },
        },
        privateTransfers: new PrivateTransfers({
            account: { address: hex(VAULT), signer: agent.signer },
            viewingKeyProvider: { getViewingKey: async () => VIEWING_KEY },
            provingProvider: new MockProofProvider(net.pool),
            discoveryProvider: new ContractDiscoveryProvider(net.pool),
            poolContractAddress: hex(net.poolAddress),
            proofInvocationFactory: {
                // Signed by the agent's own signer over the real calldata (its checks run there), then
                // handed over in the form the mock pool executes.
                create: async (user, pool, actions, details) => {
                    await real.create(user, pool, actions, details);
                    proven.push(actions);
                    return mock.create(user, pool, actions, details);
                },
            },
        }),
    });
    const settle = async (user, build) => net.executeOutside(await build(net.createPrivateTransfers(user.address, user.privateKey)).execute());
    await settle(env.alice, (t) => t.build({ autoSetup: true }).register());
    await settle(env.carol, (t) => t.build({ autoSetup: true }).register());
    return {
        agent, env, token, wire, sent, receipts,
        /** Private funds from someone else: the way every vault is funded. */
        fund: () => settle(env.alice, (t) => t.build(DISCOVER).with(env.ace, (x) => x.deposit({ amount: 100n }).transfer({ recipient: VAULT, amount: 100n }))),
        pay: async (deps) => agent.execute({ kind: "transfer", token, recipient: env.carol.address, amount: 30n }, deps ?? (await wire())),
        opened: (actions) => actions.filter((a) => a.type === "OpenChannel").map((a) => BigInt(a.input.recipient_addr)),
        created: (actions) => actions.filter((a) => a.type === "CreateEncNote").map((a) => [BigInt(a.input.recipient_addr), BigInt(a.input.amount)]),
        withdrawn: (actions) => actions.filter((a) => a.type === "Withdraw").map((a) => [BigInt(a.input.to_addr), BigInt(a.input.amount)]),
    };
}

test("register opens the vault's own channel, so its first payment names only who it pays", async () => {
    const w = await world();
    w.agent.privatePaymentsOn = async () => false;
    const done = await w.agent.register(await w.wire());
    assert.equal(done.alreadyOn, false);
    assert.deepEqual(w.sent[0].map((a) => a.type), ["SetViewingKey", "OpenChannel"]);
    assert.deepEqual(w.opened(w.sent[0]), [VAULT]);
    await w.fund();
    await w.pay();
    assert.equal(w.sent.length, 2);
    assert.deepEqual(w.opened(w.sent[1]), [w.env.carol.address]);
    assert.equal(w.agent.ownChannelTransaction, undefined);
});

/** A vault registered as the skill did before: its viewing key alone. */
async function registeredBefore() {
    const w = await world();
    const { privateTransfers, paymaster } = await w.wire();
    const { callAndProof } = await privateTransfers.build().register().execute();
    await paymaster.settle(callAndProof.call);
    assert.deepEqual(w.sent[0].map((a) => a.type), ["SetViewingKey"]);
    await w.fund();
    return w;
}

test("a vault without its own channel opens it in a transaction that pays nobody, then pays", async () => {
    const w = await registeredBefore();
    const { transactionHash } = await w.pay();
    assert.equal(w.sent.length, 3);
    const [, first, payment] = w.sent;
    // The first names the vault and nobody else: only the fee leaves, the change stays.
    assert.deepEqual(w.opened(first), [VAULT]);
    assert.deepEqual(w.withdrawn(first), [[REGISTRY, 2n]]);
    assert.deepEqual(w.created(first), [[VAULT, 98n]]);
    // The payment names who it pays, never the vault.
    assert.deepEqual(w.opened(payment), [w.env.carol.address]);
    assert.deepEqual(w.created(payment).sort(), [[w.env.carol.address, 30n], [VAULT, 66n]].sort());
    assert.equal(w.agent.ownChannelTransaction, "0xaa02");
    assert.equal(transactionHash, "0xaa03");
    // Once: the next payment needs nothing.
    await w.pay();
    assert.equal(w.sent.length, 4);
    assert.deepEqual(w.opened(w.sent[3]), []);
});

test("without a way to wire again nothing is proven, and the reason says so", async () => {
    const w = await registeredBefore();
    const { rewire: _, ...deps } = await w.wire();
    await assert.rejects(w.pay(deps), OwnChannelMissingError);
    assert.equal(w.sent.length, 1);
});

test("an unread result of the channel's transaction is never taken for the payment's", async () => {
    const w = await registeredBefore();
    w.receipts.status = "unknown";
    await assert.rejects(w.pay(), (error) => error instanceof OwnChannelUnconfirmedError && !(error instanceof TransactionUnconfirmedError) && error.transactionHash === "0xaa02" && /was not sent/.test(error.message));
    // Only the channel's transaction went out; run again, the payment goes through alone.
    assert.equal(w.sent.length, 2);
    assert.deepEqual(w.opened(w.sent[1]), [VAULT]);
    w.receipts.status = "ok";
    await w.pay();
    assert.equal(w.sent.length, 3);
    assert.deepEqual(w.opened(w.sent[2]), [w.env.carol.address]);
});

test("the vault's channel beside anything else is refused, whatever the transaction", () => {
    const own = { type: "OpenChannel", recipientAddr: VAULT, index: 0n, random: 1n, salt: 2n };
    const base = { vault: VAULT, viewingKey: VIEWING_KEY, index: 0n, salt: 5n, outflows: [], recipients: [], withdraws: false };
    const guarded = (p) => declarePayment(REGISTRY, { ...base, ...p });
    const check = (...actions) => opensOwnChannelBesideMore(VAULT, REGISTRY, actions);
    assert.equal(check({ type: "SetViewingKey", random: 1n }, own), false);
    assert.equal(check(own, guarded({})), false);
    assert.equal(check(own, guarded({ outflows: [{ token: 1n, amount: 2n }], recipients: [3n] })), true);
    assert.equal(check(own, guarded({ outflows: [{ token: 1n, amount: 2n }], recipients: [3n], withdraws: true })), true);
    assert.equal(check(own, guarded({ outflows: [{ token: 1n, amount: 2n }], interaction: { adapter: 9n, calldata: [], tokenIn: 1n, amountIn: 2n, tokenOut: 4n, minOut: 1n } })), true);
    // A claim or a shadow call publishes what it calls.
    assert.equal(check(own, { type: "ComputeAndInvoke", contractAddress: 0x99n, computeAdditionalData: [], invokeAdditionalData: [] }), true);
    // Without the vault's own channel there is nothing to hold back.
    assert.equal(check({ ...own, recipientAddr: 3n }, guarded({ outflows: [{ token: 1n, amount: 2n }], recipients: [3n] })), false);
});
