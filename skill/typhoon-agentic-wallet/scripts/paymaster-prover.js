// Proving through Typhoon's paymaster: every transaction but a private transfer to an address
// already in the STRK20 pool, which is the only one proven on this machine (local-prover.js).
// StarkWare's STRK20 pools accept a
// swap's, stake's or loan's output and a shadow call's payout only with a screening attestation,
// and only the Starknet Foundation's prover attaches it. The paymaster (TYPHOON_PAYMASTER_URL,
// POST /prove) proves the transaction there, through Starkscan's STRK20 prover relay, with its own
// Starkscan key: the agent holds no key.
//
//   POST {paymaster}/prove     { block_id, transaction } (the starknet_proveTransaction params,
//                              unchanged) → 202 { id, pollAfterSeconds }
//   GET  {paymaster}/prove/id  until `status` is `succeeded` (with the prover's `result`) or `failed`
//
// The request is the whole transaction, the vault's viewing key included (the pool's
// `compile_actions` takes it): the paymaster, Starkscan and the prover see it.

/**
 * A screened proof that failed, with whether running the same command again could succeed
 * (`final`: false only when nothing was spent, or the paymaster gives the same job back).
 */
export class ScreenedProofError extends Error {
    code;
    final;
    starkscanJob;
    constructor(code, message, { final = true, starkscanJob } = {}) {
        super(message);
        this.name = "ScreenedProofError";
        this.code = code;
        this.final = final;
        this.starkscanJob = starkscanJob;
    }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clampSeconds = (s, fallback) => {
    const n = Number(s);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.max(n, 2), 60) : fallback;
};

/** A STRK20 `ProofProviderInterface` that proves through the paymaster's /prove. */
export class PaymasterProofProvider {
    options;
    /** Each proof this provider got: { id, attested }. */
    jobs = [];
    constructor(options) {
        if (!options.paymasterUrl)
            throw new Error("PaymasterProofProvider needs the paymaster's URL");
        this.options = options;
    }
    getDefaultDetails() {
        return this.options.defaults.getDefaultDetails();
    }
    async prove(invocation, blockIdentifier) {
        const blockId = blockIdentifier ?? "latest";
        // Proven against an explicit block: a moving tag could prove against state the
        // transaction's notes are not in yet.
        const block_id = typeof blockId === "number" || typeof blockId === "bigint" ? { block_number: Number(blockId) } : blockId;
        if (typeof block_id !== "object" || block_id === null || (block_id.block_number === undefined && block_id.block_hash === undefined)) {
            throw new Error(`a screened proof needs an explicit proving block, not ${JSON.stringify(blockId)}`);
        }
        const { log = () => { } } = this.options;
        const body = JSON.stringify({ block_id, transaction: invocation });
        const started = await this.start(body);
        log(`paymaster: proving the screened transaction (${started.id})`);
        const result = await this.poll(started);
        if (typeof result?.proof !== "string" || !result.proof || !Array.isArray(result.proof_facts)) {
            throw new ScreenedProofError("SCREENED_PROOF_BAD_RESULT", "the paymaster returned no usable proof");
        }
        const attested = Boolean(result.additional_data?.signature);
        this.jobs.push({ id: started.id, attested });
        // As the STRK20 SDK's ProvingServiceProofProvider: the pool's L2-to-L1 message carries the
        // server actions ([class_hash, ...actions]) the settle's apply_actions takes.
        const pool = BigInt(invocation.sender_address);
        const poolMessage = (result.l2_to_l1_messages ?? []).find((m) => BigInt(m.from_address) === pool);
        return {
            data: result.proof,
            output: poolMessage?.payload ?? [],
            proofFacts: result.proof_facts,
            additionalData: result.additional_data,
        };
    }
    url(path) {
        return `${this.options.paymasterUrl.replace(/\/+$/, "")}${path}`;
    }
    /** POSTs the request. A retry after no answer is safe: the paymaster gives the same job back. */
    async start(body) {
        const { fetch: send = fetch, sleep: pause = sleep } = this.options;
        for (let attempt = 0; ; attempt++) {
            let response;
            try {
                response = await send(this.url("/prove"), {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body,
                    signal: AbortSignal.timeout(60_000),
                });
            }
            catch (error) {
                if (attempt < 2) {
                    await pause(5_000 * (attempt + 1));
                    continue;
                }
                throw new ScreenedProofError("PAYMASTER_UNREACHABLE", `the paymaster could not be reached (${error instanceof Error ? error.message : String(error)})`, { final: false });
            }
            const reply = await response.json().catch(() => ({}));
            if (response.status === 202 && reply?.ok && typeof reply.id === "string")
                return reply;
            const code = typeof reply?.code === "string" ? reply.code : `HTTP_${response.status}`;
            const reason = typeof reply?.reason === "string" ? reply.reason : `HTTP ${response.status}`;
            if (code === "PROVING_OFF" || response.status === 404)
                throw new ScreenedProofError("TY_SCREENING_UNAVAILABLE", `the paymaster does not prove screened transactions (${reason})`);
            // Refused before anything was spent: a rate limit or today's budget, both renew.
            if (response.status === 429)
                throw new ScreenedProofError(code, reason, { final: true });
            if (response.status >= 500 && attempt < 2) {
                await pause(5_000 * (attempt + 1));
                continue;
            }
            throw new ScreenedProofError(code, `the paymaster refused to prove it: ${reason}`, { final: response.status < 500 });
        }
    }
    /** Polls the job until it ends; the prover's `result` on success. */
    async poll(started) {
        const { fetch: send = fetch, sleep: pause = sleep, maxWaitMs = 13 * 60_000, ProvingServiceError } = this.options;
        const deadline = Date.now() + maxWaitMs;
        let wait = clampSeconds(started.pollAfterSeconds, 10);
        for (;;) {
            if (Date.now() + wait * 1000 > deadline) {
                // Proofs are valid for a few hundred blocks only; a late one could not settle anyway.
                throw new ScreenedProofError("SCREENED_PROOF_TIMEOUT", `the screened proof was not done within ${Math.round(maxWaitMs / 60_000)} minutes`);
            }
            await pause(wait * 1000);
            let response;
            try {
                response = await send(this.url(`/prove/${encodeURIComponent(started.id)}`), { signal: AbortSignal.timeout(30_000) });
            }
            catch {
                wait = 10;
                continue;
            }
            const reply = await response.json().catch(() => ({}));
            if (!response.ok) {
                if (response.status === 429 || response.status >= 500) {
                    wait = 10;
                    continue;
                }
                throw new ScreenedProofError(reply?.code ?? `HTTP_${response.status}`, `the paymaster lost the screened proof (${reply?.reason ?? `HTTP ${response.status}`})`);
            }
            if (reply.status === "succeeded")
                return reply.result;
            if (reply.status === "failed") {
                const error = reply.error ?? {};
                // The prover's own refusal (a screening verdict): the STRK20 SDK's error shape, which
                // the command maps to SCREENING_REJECTED / SCREENING_UNAVAILABLE.
                if (error.prover && ProvingServiceError)
                    throw new ProvingServiceError(error.prover.code, String(error.prover.message ?? "Transaction rejected"), error.prover.data);
                throw new ScreenedProofError(error.code ?? "SCREENED_PROOF_FAILED", String(error.reason ?? "the screened proof failed"), { final: error.final !== false, starkscanJob: error.starkscanJob });
            }
            wait = clampSeconds(reply.pollAfterSeconds, 10);
        }
    }
}
