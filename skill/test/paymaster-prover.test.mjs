// The skill's screened proofs: sent unproven to Typhoon's paymaster (POST /prove), polled, and
// turned into the STRK20 SDK's proof. Against a stand-in for the paymaster.
//
//   node --test skill/test/*.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { PaymasterProofProvider } from "../typhoon-agentic-wallet/scripts/paymaster-prover.js";

const POOL = "0x254a6b2997ef52e9f830ce1f543f6b29768295e8d17e2267d672c552cfe0d91";
const invocation = { type: "INVOKE", sender_address: POOL, calldata: ["0x1", "0x2"], signature: [] };
const RESULT = {
    proof: "AAAA",
    proof_facts: ["0x1", "0x2"],
    l2_to_l1_messages: [{ from_address: POOL, to_address: "0x0", payload: ["0xc1a55", "0x7"] }],
    additional_data: { signature: { issued_at: 1797000000, sig_r: "0x11", sig_s: "0x22" } },
};

class FakeProvingServiceError extends Error {
    constructor(code, message, data) {
        super(message);
        this.name = "ProvingServiceError";
        this.code = code;
        this.data = data;
    }
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(script) {
    const calls = [];
    const fetch = async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body });
        const next = script.shift();
        if (!next) throw new Error(`unexpected request ${init.method ?? "GET"} ${url}`);
        return typeof next === "function" ? next() : next;
    };
    const provider = new PaymasterProofProvider({
        paymasterUrl: "https://paymaster.example/",
        defaults: { getDefaultDetails: () => ({}) },
        ProvingServiceError: FakeProvingServiceError,
        fetch,
        sleep: async () => {},
    });
    return { provider, calls };
}

const started = () => json(202, { ok: true, id: "job-1", status: "proving", pollAfterSeconds: 10 });

test("sends the unproven transaction to the paymaster and returns the remote proof", async () => {
    const { provider, calls } = setup([
        started(),
        json(200, { ok: true, status: "proving", pollAfterSeconds: 10 }),
        json(200, { ok: true, status: "succeeded", result: RESULT }),
    ]);
    const proof = await provider.prove(invocation, 100);
    assert.deepEqual(proof, { data: "AAAA", output: ["0xc1a55", "0x7"], proofFacts: ["0x1", "0x2"], additionalData: RESULT.additional_data });
    assert.equal(calls[0].url, "https://paymaster.example/prove");
    assert.equal(calls[0].method, "POST");
    assert.deepEqual(JSON.parse(calls[0].body), { block_id: { block_number: 100 }, transaction: invocation });
    // No credential of any kind goes with it: the paymaster holds the Starkscan key.
    assert.deepEqual(Object.keys(calls[0].headers), ["content-type"]);
    assert.equal(calls[1].url, "https://paymaster.example/prove/job-1");
    assert.deepEqual(provider.jobs, [{ id: "job-1", attested: true }]);
});

test("a network error on start retries the same request (the paymaster gives the same job back)", async () => {
    const { provider, calls } = setup([
        () => {
            throw new TypeError("fetch failed");
        },
        started(),
        json(200, { ok: true, status: "succeeded", result: RESULT }),
    ]);
    await provider.prove(invocation, 100);
    const posts = calls.filter((c) => c.method === "POST");
    assert.equal(posts.length, 2);
    assert.equal(posts[0].body, posts[1].body);
});

test("a paymaster that does not prove: TY_SCREENING_UNAVAILABLE", async () => {
    const { provider } = setup([json(404, { ok: false, code: "PROVING_OFF", reason: "no Starkscan key" })]);
    await assert.rejects(provider.prove(invocation, 100), (e) => e.code === "TY_SCREENING_UNAVAILABLE" && e.final === true);
});

test("today's budget used up: refused before anything is proven", async () => {
    const { provider, calls } = setup([json(429, { ok: false, code: "STARKSCAN_BUDGET", reason: "renews at 00:00 UTC" })]);
    await assert.rejects(provider.prove(invocation, 100), (e) => e.code === "STARKSCAN_BUDGET" && e.final === true);
    assert.equal(calls.length, 1);
});

test("a failed proof keeps the paymaster's code; a screening refusal the prover's error", async () => {
    {
        const { provider } = setup([started(), json(200, { ok: true, status: "failed", error: { code: "STARKSCAN_PROOF_FAILED", reason: "Reverted", final: true, starkscanJob: "prv_1" } })]);
        await assert.rejects(provider.prove(invocation, 100), (e) => e.code === "STARKSCAN_PROOF_FAILED" && e.final === true && e.starkscanJob === "prv_1");
    }
    {
        const { provider } = setup([
            started(),
            json(200, { ok: true, status: "failed", error: { code: "PROVER_REJECTED", reason: "x", final: true, prover: { code: 10000, message: "Transaction rejected", data: "address_blocked" } } }),
        ]);
        await assert.rejects(provider.prove(invocation, 100), (e) => e.name === "ProvingServiceError" && e.code === 10000 && e.data === "address_blocked");
    }
});

test("needs an explicit proving block", async () => {
    const { provider, calls } = setup([]);
    await assert.rejects(provider.prove(invocation, "latest"), /explicit proving block/);
    assert.equal(calls.length, 0);
});
