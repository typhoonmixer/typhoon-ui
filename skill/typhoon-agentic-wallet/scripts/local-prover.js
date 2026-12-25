// The local SNIP-36 prover, used only for a private transfer to an address already in the STRK20
// pool (cli.js `proverFor`); the paymaster proves the rest (paymaster-prover.js). The skill ships `typhoon-prover`, StarkWare's transaction prover built
// as a one-shot command, and the STRK20 SDK proves through it on the
// agent's machine instead of sending the payment to a remote proving service. The proof needs the
// vault's viewing key (the guardrails derive runs inside it), so proving locally keeps that key on
// the agent's machine.
//
// The command takes the `starknet_proveTransaction` params on stdin and prints the JSON-RPC result
// or error StarkWare's service would answer; this provider turns that into the STRK20 SDK's
// `Proof` exactly as its `ProvingServiceProofProvider` does, and its errors into the same
// `ProvingServiceError`.
//
// The prover is run only once its SHA-256 matches a pinned one (`sha256File`, checked by the
// command), and with an environment that holds none of the agent's keys (`proverEnvironment`):
// it needs only the request on stdin. The node's URL goes in its environment too
// (`TYPHOON_RPC_URL`), never on its command line: node URLs often carry an API key, and every
// user of the machine can read a process's command line, while its environment is readable only by
// its own user. The prover refuses `--rpc-url`. Its errors quote the URL they failed on ("error
// sending request for url (…)"): this provider removes the URL's API-key parts from every error
// it raises, so a caller that prints one never prints the key.
//
// Screening. A transaction whose settle the pool screens (a contract interaction: the registry
// deposits its output into the vault's open note; the pool's default policy for a depositor is
// `Required`) needs a screening attestation, which the proving service attaches to the proof
// (`additional_data.signature`) after asking its proof interceptor. With `screeningUrl` set, this
// provider asks one the same way, alongside the proof: StarkWare's `proof-interceptor`, run with
// screening credentials, answering `starknet_checkTransaction` (what the prover's own
// `blocking_check_url` sends; its allow answer is `{ allowed: true, additional_data? }`, its refusal
// error 10000). A refusal, or a check that could not be made, fails the proof: it fails closed, as
// StarkWare's prover does at the pinned sequencer revision (`blocking_check_fail_open` defaults to
// false). A settle without the attestation would only revert on-chain. The request is the whole
// transaction, viewing key included, like the proof request: the interceptor should run on this
// machine.
//
// Why here and not in `typhoon-prover` (whose library has that same check, left off): the
// library's client accepts any TLS certificate (`danger_accept_invalid_certs`), harmless for the
// loopback sidecar it was written for but not for a remote URL sent the viewing key, while
// `fetch` checks certificates. And failing closed, the library answers a check that could not be
// made like a refusal (both "Transaction blocked"), where this keeps the service's own error, so
// "retry later" and "refused" stay apart. The binary, and what it proves, are the same for
// payments and swaps.
import { spawn } from "node:child_process";
import { startRpcRelay } from "./rpc-relay.js";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { redact, urlSecretForms } from "./redact.js";
/** SHA-256 of a file, as lowercase hex. */
export function sha256File(path) {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
}
/** What the prover may see of this process's environment: how to reach the node, never a key. */
const PROVER_ENVIRONMENT = [
    "PATH",
    "HOME",
    "TMPDIR",
    "LANG",
    "RUST_LOG",
    "RUST_BACKTRACE",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
    "https_proxy",
    "http_proxy",
    "no_proxy",
    // Windows: programs need these system paths (networking and TLS fail without SystemRoot).
    "SystemRoot",
    "SystemDrive",
    "windir",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "PATHEXT",
    "ComSpec",
];
/** The environment the prover runs with: `source` without anything not on the list above. */
export function proverEnvironment(source = process.env) {
    const env = {};
    for (const name of PROVER_ENVIRONMENT)
        if (source[name] !== undefined)
            env[name] = source[name];
    return env;
}
/** A STRK20 `ProofProviderInterface` that proves on this machine with `typhoon-prover`. */
export class LocalProofProvider {
    options;
    constructor(options) {
        this.options = options;
    }
    getDefaultDetails() {
        return this.options.defaults.getDefaultDetails();
    }
    async prove(invocation, blockIdentifier) {
        const blockId = blockIdentifier ?? "latest";
        const params = {
            block_id: typeof blockId === "number" || typeof blockId === "bigint" ? { block_number: Number(blockId) } : blockId,
            transaction: invocation,
        };
        const { binary, rpcUrl, chainId, run = runProver, screeningUrl } = this.options;
        const urlForms = urlSecretForms([rpcUrl, screeningUrl ?? ""]);
        const scrub = (text) => redact(text, urlForms);
        // Asked alongside the proof; awaited once the proof is made (a refusal must not leave a
        // rejected promise unobserved meanwhile).
        const screening = screeningUrl
            ? this.screen(screeningUrl, params, scrub).then((additionalData) => ({ additionalData }), (error) => ({ error }))
            : undefined;
        // The prover reads the node through a local relay that paces and retries (./rpc-relay.js).
        const relay = await startRpcRelay(rpcUrl);
        let outcome;
        try {
            const env = { ...proverEnvironment(), TYPHOON_RPC_URL: relay.url };
            outcome = await run(binary, ["--chain-id", chainId], JSON.stringify(params), env);
        }
        finally {
            await relay.close();
        }
        const reply = parseReply(outcome);
        if (reply.error) {
            const { code, message, data } = reply.error;
            throw new this.options.ProvingServiceError(code, scrub(String(message)), typeof data === "string" ? scrub(data) : undefined);
        }
        const result = reply.result;
        if (typeof result?.proof !== "string" || !result.proof || !Array.isArray(result.proof_facts)) {
            throw new Error(scrub(`the local prover returned an invalid result: ${JSON.stringify(result).slice(0, 300)}`));
        }
        // As the STRK20 SDK's ProvingServiceProofProvider: the pool's L2-to-L1 message carries the
        // server actions ([class_hash, ...actions]) the settle's apply_actions takes.
        const pool = BigInt(invocation.sender_address);
        const poolMessage = (result.l2_to_l1_messages ?? []).find((m) => BigInt(m.from_address) === pool);
        let additionalData = result.additional_data;
        if (screening) {
            const verdict = await screening;
            if ("error" in verdict)
                throw verdict.error;
            additionalData = verdict.additionalData ?? additionalData;
        }
        return {
            data: result.proof,
            output: poolMessage?.payload ?? [],
            proofFacts: result.proof_facts,
            additionalData,
        };
    }
    /**
     * `starknet_checkTransaction` on the proof interceptor: the `additional_data` of an allowed
     * transaction (with the screening signature when it needs one), or the service's refusal.
     */
    async screen(url, params, scrub) {
        const { fetch: send = fetch, screeningTimeoutMs = 30_000, ProvingServiceError } = this.options;
        const failed = (detail) => new ProvingServiceError(-32603, "Screening check failed", scrub(detail));
        let reply;
        try {
            const response = await send(url, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ jsonrpc: "2.0", method: "starknet_checkTransaction", params, id: 1 }),
                signal: AbortSignal.timeout(screeningTimeoutMs),
            });
            if (!response.ok)
                throw new Error(`HTTP ${response.status}`);
            reply = (await response.json());
        }
        catch (error) {
            throw failed(`the screening service could not be asked: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (reply?.error) {
            // 10000: the service refused the transaction (its reason is an opaque code).
            const { code, message, data } = reply.error;
            throw new ProvingServiceError(code, scrub(String(message)), typeof data === "string" ? scrub(data) : undefined);
        }
        if (!reply || typeof reply.result !== "object" || reply.result === null)
            throw failed("no answer");
        if (reply.result.allowed !== true)
            throw failed("the screening service did not allow the transaction");
        const data = reply.result.additional_data;
        return data && typeof data === "object" ? data : undefined;
    }
}
function parseReply(outcome) {
    try {
        const reply = JSON.parse(outcome.stdout);
        if (reply && typeof reply === "object" && ("result" in reply || "error" in reply))
            return reply;
    }
    catch {
        // no answer: explained below
    }
    const how = outcome.signal === "SIGKILL"
        ? "was killed (SIGKILL), most likely for lack of memory: a proof needs about 3-4 GB free"
        : outcome.signal === "SIGILL"
            ? "stopped on an unsupported instruction (SIGILL): it needs a CPU with AVX2"
            : outcome.signal
                ? `was stopped (${outcome.signal})`
                : `exited with code ${outcome.code}`;
    const log = outcome.stderr.trim().split("\n").slice(-5).join("\n");
    return { error: { code: -32603, message: "Local prover failed", data: `typhoon-prover ${how} without an answer${log ? `:\n${log}` : ""}` } };
}
/**
 * Runs the prover with `input` on stdin and `env` as its whole environment (by default
 * `proverEnvironment()`); collects stdout and the end of stderr.
 */
export function runProver(binary, args, input, env = proverEnvironment()) {
    return new Promise((resolve, reject) => {
        const child = spawn(binary, args, { stdio: ["pipe", "pipe", "pipe"], env });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
        // Logs can be long: keep the last 64 KiB.
        child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr = (stderr + chunk).slice(-65_536)));
        child.on("error", (error) => reject(new Error(`could not run the local prover ${binary}: ${error.message}`)));
        child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
        child.stdin.on("error", () => {
            // The prover exited before reading its input; "close" reports why.
        });
        child.stdin.end(input);
    });
}
