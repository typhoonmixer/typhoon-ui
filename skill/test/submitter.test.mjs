// The paymaster client's refusals: a proof Starknet refuses (PROOF_REJECTED) is its own, final
// error; a Typhoon refusal keeps its code; anything else stays a plain error.
import assert from "node:assert/strict";
import test from "node:test";
import { Paymaster, ProofRejectedError } from "../typhoon-agentic-wallet/scripts/submitter.js";
import { TyphoonError } from "../typhoon-agentic-wallet/scripts/guardrails.js";

/** Runs `body` with `fetch` answering `status` and `reply`. */
async function withReply(status, reply, body) {
    const real = globalThis.fetch;
    globalThis.fetch = async () => new Response(JSON.stringify(reply), { status, headers: { "content-type": "application/json" } });
    try {
        return await body(new Paymaster("https://paymaster.example/"));
    }
    finally {
        globalThis.fetch = real;
    }
}

const proof = { data: "AAAA", proofFacts: ["0x1"] };
const call = { contractAddress: "0x1", entrypoint: "apply_actions", calldata: [] };

test("a proof Starknet refuses comes back as PROOF_REJECTED, with the paymaster's reason", async () => {
    const reason = "Starknet refused the proof: the prover that made it does not match the network's proof verifier";
    await withReply(422, { ok: false, code: "PROOF_REJECTED", reason }, async (paymaster) => {
        await assert.rejects(paymaster.settle(call, proof), (error) => {
            assert.ok(error instanceof ProofRejectedError);
            assert.equal(error.code, "PROOF_REJECTED");
            assert.equal(error.message, reason);
            return true;
        });
    });
    await withReply(422, { ok: false, code: "PROOF_REJECTED" }, async (paymaster) => {
        await assert.rejects(paymaster.settle(call, proof), (error) => error instanceof ProofRejectedError && /Nothing was sent or paid/.test(error.message));
    });
});

test("a Typhoon refusal keeps its code; other refusals stay plain errors", async () => {
    await withReply(422, { ok: false, code: "TY_FEE_NOT_PAID", reason: "simulation" }, async (paymaster) => {
        await assert.rejects(paymaster.settle(call, proof), (error) => error instanceof TyphoonError && error.code === "TY_FEE_NOT_PAID");
    });
    await withReply(400, { ok: false, code: "NOT_SENT", reason: "the node said \"busy\"" }, async (paymaster) => {
        await assert.rejects(paymaster.settle(call, proof), (error) => !(error instanceof ProofRejectedError) && /the paymaster refused: NOT_SENT/.test(error.message));
    });
    await withReply(200, { ok: true, transactionHash: "0xabc" }, async (paymaster) => {
        assert.equal(await paymaster.settle(call, proof), "0xabc");
    });
});
