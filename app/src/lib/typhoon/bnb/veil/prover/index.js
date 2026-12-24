// `veil-evm-sdk/prover`: proves a derive call in the browser, with veil-evm-prover's threaded
// wasm32 build (`dist/prover/pkg-threads`: rayon on Web Workers; byte-identical to the native
// prover, PROVENANCE.md). Browser only: the prover runs in a module Web Worker and reads the chain
// with a synchronous XMLHttpRequest.
//
//   const prepared = await prepareDerive({ rpc, pool, name, params, signer });
//   const proved = await proveDerive({ rpcUrl, chainId: prepared.chainId, deployment,
//                                      calldata: prepared.calldata, block: prepared.block,
//                                      programHash });
//   const plan = await planSettle({ rpc, pool, loader, name, statement: proved.statement,
//                                   envelope: proved.envelope });
//   await sendSettle(window.ethereum, plan);
//
// The page must be cross-origin isolated (HTTP headers `Cross-Origin-Opener-Policy: same-origin`
// and `Cross-Origin-Embedder-Policy: require-corp`): the threads share one wasm memory
// (SharedArrayBuffer); proveDerive refuses before starting otherwise. Memory: about 2.2 GB of wasm
// memory per proof (measured: Chrome, Firefox and WebKit, 4–16 threads).
import { MAX_THREADS, NOT_ISOLATED } from "./common.js";
export { MAX_THREADS };
/** Whether this page can run the prover (cross-origin isolated: SharedArrayBuffer). */
export function proverAvailable() {
    return typeof globalThis !== "undefined" && globalThis.crossOriginIsolated === true;
}
/** Proves a derive call in a fresh Web Worker; the worker is terminated after the proof. */
export function proveDerive(i) {
    if (typeof Worker === "undefined")
        throw new Error("proveDerive runs in a browser (Web Workers); natively use veil-evm-prover's prove_chain");
    if (!/^https?:\/\//.test(i.rpcUrl))
        throw new Error("rpcUrl must be an absolute http(s) URL (the worker calls it)");
    if (!proverAvailable())
        throw new Error(NOT_ISOLATED);
    // Typhoon: the worker, common.js and pkg-threads/ are served from public/prover/ (`proverBase`).
    if (i.proverBase === undefined)
        throw new Error("proverBase is required: the folder serving worker.js, common.js and pkg-threads/");
    const base = new URL(String(i.proverBase), location.href);
    const workerUrl = new URL("worker.js", base.href.endsWith("/") ? base : new URL(base.href + "/"));
    const worker = new Worker(workerUrl, { type: "module" });
    const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || MAX_THREADS;
    const threads = i.threads ?? Math.min(MAX_THREADS, cores);
    // A prover thread that dies says so here: the worker would wait for that thread for ever.
    const failures = new BroadcastChannel(`typhoon-prover-failures:${crypto.randomUUID()}`);
    return new Promise((resolve, reject) => {
        const end = () => {
            worker.terminate();
            failures.close();
        };
        const stop = (e) => {
            end();
            reject(e);
        };
        failures.onmessage = (e) => stop(new Error(String(e.data)));
        if (i.signal?.aborted)
            return stop(new Error("aborted"));
        i.signal?.addEventListener("abort", () => stop(new Error("aborted")), { once: true });
        worker.onerror = (e) => stop(new Error(`prover worker: ${e.message || "failed to start (are worker.js, common.js and pkg-threads/ served next to each other?)"}`));
        worker.onmessage = (e) => {
            const d = e.data;
            if (d.type === "log")
                i.onLog?.(d.line);
            else if (d.type === "error")
                stop(new Error(d.message));
            else if (d.type === "done") {
                end();
                resolve({
                    proof: d.proof,
                    envelope: d.envelope,
                    statementJson: d.json,
                    statement: JSON.parse(d.json),
                    ms: d.ms,
                    memoryBytes: d.memoryBytes,
                    heapPeakBytes: d.heapPeakBytes,
                    threads: d.threads,
                });
            }
        };
        const hex = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
        worker.postMessage({
            rpcUrl: i.rpcUrl,
            chainId: BigInt(i.chainId).toString(),
            deployment: typeof i.deployment === "string" ? i.deployment : JSON.stringify(i.deployment),
            calldata: i.calldata,
            block: i.block === undefined ? null : Number(i.block),
            programHash: i.programHash === undefined ? null : hex(i.programHash),
            threads,
            failures: failures.name,
        });
    });
}
