// Sending the agent's transactions: through Typhoon's paymaster (paymaster/), which sends each
// one from its own account and pays its gas and the STRK20 pool's fee. The agent has no gas
// account. It pays Typhoon's fee, privately, out of the vault's STRK notes in the pool, inside each
// proven transaction, to the treasury (agent.js adds it).
import { typhoonErrorFrom } from "./guardrails.js";
/**
 * A transaction was sent, but whether it succeeded could not be read (the wait timed out, the
 * node failed). It may still go through, so sending it again could do it twice.
 */
export class TransactionUnconfirmedError extends Error {
    transactionHash;
    constructor(transactionHash, cause) {
        super(`transaction ${transactionHash} was sent but its result could not be read (${cause instanceof Error ? cause.message : String(cause)})`);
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
export async function confirmTransaction(provider, transactionHash) {
    let receipt;
    try {
        receipt = await provider.waitForTransaction(transactionHash);
    }
    catch (error) {
        throw new TransactionUnconfirmedError(transactionHash, error);
    }
    if (receipt.isSuccess())
        return receipt;
    const reason = receipt.isReverted() ? receipt.revert_reason : undefined;
    throw typhoonErrorFrom(reason) ?? new Error(`transaction ${transactionHash} failed${reason ? `: ${reason}` : ""}`);
}
/**
 * Starknet refused the transaction's proof itself (the paymaster's `PROOF_REJECTED`). Nothing was
 * sent or paid, and sending the same proof again is refused the same way: final.
 */
export class ProofRejectedError extends Error {
    code = "PROOF_REJECTED";
    constructor(reason) {
        super(reason);
        this.name = "ProofRejectedError";
    }
}
/** Typhoon's paymaster at `url` (TYPHOON_PAYMASTER_URL). */
export class Paymaster {
    url;
    constructor(url) {
        this.url = url.replace(/\/+$/, "");
    }
    /** Sends a proven transaction (`apply_actions` and its proof); returns its hash. */
    settle(call, proof) {
        return this.post("/settle", { call: plainCall(call), proof: proof.data, proofFacts: proof.proofFacts });
    }
    /** Sends public calls anyone may make (the registry's `refresh_price`); returns the hash. */
    relay(calls) {
        return this.post("/relay", { calls: calls.map(plainCall) });
    }
    /** The paymaster's state: whether it is up, its STRK, the pool's fee. */
    async health() {
        const res = await fetch(`${this.url}/health`);
        return res.json();
    }
    async post(path, body) {
        let res;
        try {
            res = await fetch(`${this.url}${path}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
        }
        catch (error) {
            throw new Error(`the paymaster could not be reached (${error instanceof Error ? error.message : String(error)})`, { cause: error });
        }
        const reply = await res.json().catch(() => ({}));
        if (res.ok && reply.ok && typeof reply.transactionHash === "string")
            return reply.transactionHash;
        if (reply.code === "PROOF_REJECTED")
            throw new ProofRejectedError(typeof reply.reason === "string" && reply.reason ? reply.reason : "Starknet refused the proof: this skill's prover does not match the network's proof verifier. Nothing was sent or paid");
        // A Typhoon refusal found by the paymaster's simulation keeps its code.
        throw typhoonErrorFrom(reply.code) ?? new Error(`the paymaster refused: ${reply.code ?? res.status}${reply.reason ? ` (${reply.reason})` : ""}`);
    }
}
const plainCall = (c) => ({
    contractAddress: String(c.contractAddress),
    entrypoint: c.entrypoint,
    calldata: (c.calldata ?? []).map((x) => (typeof x === "bigint" ? `0x${x.toString(16)}` : String(x))),
});
