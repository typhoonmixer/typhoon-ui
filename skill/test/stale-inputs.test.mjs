// A transaction right after a move of the vault's that writes no agent record (a shadow call, a
// claim, a bridge out's release, the owner's own transaction) is proven 10 blocks back, where the
// notes that move spent still look unspent: the pool would refuse it on-chain. The agent finds such
// inputs before proving, waits until the proving block sees the move, and builds the transaction
// again (TY-41).
import assert from "node:assert/strict";
import { test } from "node:test";
import { StaleInputsError, TyphoonAgent, staleInputsFrom } from "../typhoon-agentic-wallet/scripts/agent.js";
import { encodeCompileCalldata } from "../typhoon-agentic-wallet/scripts/actions.js";
import { computeNullifier } from "../typhoon-agentic-wallet/scripts/crypto.js";
// The STRK20 SDK's own nullifier (not exported by its package entry): the one the pool's discovery uses.
import { compute_nullifier } from "../typhoon-agentic-wallet/node_modules/@starkware-libs/starknet-privacy-sdk/dist/utils/hashes.js";

const VAULT = 0x7a17n;
const POOL = 0x9001n;
const VIEWING_KEY = 0x2b5e_6f1a_0c3d_4e5f_6a7b_8c9d_0e1f_2a3b_4c5d_6e7f_8091_a2b3_c4d5_e6f7n;
const CK = 0x51d0_c4a7_77ee_3e01_99aa_0b0b_1234_5678_9abc_def0_0fed_cba9_8765_4321n;
const STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn;
const USDC = 0x0c0cn;

const useNote = (token, index) => ({ type: "UseNote", channelKey: CK, token, index });

test("the agent's nullifier is STRK20's", () => {
    for (const [ck, token, index, k] of [
        [CK, STRK, 0n, VIEWING_KEY],
        [CK, USDC, 7n, VIEWING_KEY],
        [1n, 2n, 3n, 4n],
    ])
        assert.equal(computeNullifier(ck, token, index, k), compute_nullifier(ck, token, index, k));
});

/** An agent whose pool reads come from `spentAt(nullifier, block)`, its proving block from `provingBlocks`. */
function agentWith({ spentAt, provingBlocks = [100n] }) {
    const agent = new TyphoonAgent({ provider: {}, registry: 0x5e9n, vault: VAULT, pool: POOL, viewingKey: VIEWING_KEY, agentPrivateKey: 0x5eedn, chainId: "SN_SEPOLIA" });
    const reads = [];
    agent.reader = {
        isNullifierSpent: async (pool, nullifier, block) => {
            assert.equal(pool, POOL);
            reads.push(block);
            return spentAt(nullifier, block);
        },
    };
    let i = 0;
    agent.provingBlock = async () => provingBlocks[Math.min(i++, provingBlocks.length - 1)];
    return { agent, reads };
}

test("a transaction spending a note already spent at the chain's head is refused before proving", async () => {
    const spent = computeNullifier(CK, STRK, 0n, VIEWING_KEY);
    const { agent, reads } = agentWith({ spentAt: (n, block) => n === spent && block === "pre_confirmed" });
    const actions = [useNote(STRK, 0n), useNote(USDC, 1n), { type: "Withdraw", toAddr: 1n, token: STRK, amount: 5n, random: 9n }];
    await assert.rejects(agent.assertInputsUnspent(actions), (error) => error instanceof StaleInputsError && error.nullifiers.length === 1 && error.nullifiers[0] === spent);
    // Only the notes it spends are read, at the head.
    assert.deepEqual(reads, ["pre_confirmed", "pre_confirmed"]);
    await agent.assertInputsUnspent([useNote(USDC, 1n)]);
    await agent.assertInputsUnspent([{ type: "SetViewingKey", random: 1n }]);
});

test("the agent's signer checks the inputs before it signs anything", async () => {
    const spent = computeNullifier(CK, STRK, 3n, VIEWING_KEY);
    const { agent } = agentWith({ spentAt: (n) => n === spent });
    const call = (actions) => ({ contractAddress: `0x${POOL.toString(16)}`, entrypoint: "compile_actions", calldata: encodeCompileCalldata(VAULT, VIEWING_KEY, actions).map((x) => `0x${x.toString(16)}`) });
    await assert.rejects(agent.signer.signTransaction([call([useNote(STRK, 3n)])], { chainId: "0x534e5f5345504f4c4941" }), StaleInputsError);
    assert.equal(agent.signer.lastSigned, undefined);
    const signature = await agent.signer.signTransaction([call([useNote(STRK, 4n)])], { chainId: "0x534e5f5345504f4c4941" });
    assert.equal(signature.length, 3);
});

test("the agent waits until the proving block sees the move, then builds the transaction again", async () => {
    const spent = computeNullifier(CK, STRK, 0n, VIEWING_KEY);
    // The move landed at block 105: the proving block sees it from 105 on.
    const { agent } = agentWith({ spentAt: (n, block) => n === spent && (block === "pre_confirmed" || block >= 105), provingBlocks: [106n] });
    const fresh = { name: "fresh" };
    const seen = [];
    const result = await agent.withSettledInputs({ name: "stale", rewire: async () => fresh }, async (deps) => {
        seen.push(deps.name);
        // The STRK20 SDK may wrap what the signer threw.
        if (deps.name === "stale")
            throw new Error("execute failed", { cause: new StaleInputsError([spent]) });
        return "settled";
    });
    assert.equal(result, "settled");
    assert.deepEqual(seen, ["stale", "fresh"]);
    assert.equal(agent.staleWaits, 1);
});

test("without a way to wire again, or after three tries, the stale-inputs error goes to the caller", async () => {
    const spent = computeNullifier(CK, STRK, 0n, VIEWING_KEY);
    const { agent } = agentWith({ spentAt: () => true });
    const stale = () => {
        throw new Error("wrapped", { cause: new StaleInputsError([spent]) });
    };
    await assert.rejects(agent.withSettledInputs({}, stale), StaleInputsError);
    let tries = 0;
    await assert.rejects(
        agent.withSettledInputs({ rewire: async () => ({}) }, async (deps) => {
            tries++;
            return stale(deps);
        }),
        StaleInputsError,
    );
    assert.equal(tries, 3);
    // Any other error is the caller's, untouched.
    const other = new Error("TY_MAX_PER_TX_EXCEEDED");
    await assert.rejects(agent.withSettledInputs({ rewire: async () => ({}) }, async () => { throw other; }), (error) => error === other);
    assert.equal(staleInputsFrom(other), undefined);
});
