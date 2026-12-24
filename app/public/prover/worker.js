// The Veil EVM prover (veil-evm-prover's threaded wasm32 build, `prover/pkg-threads`) in a module Web Worker. A
// proof holds ~2.2 GB of wasm memory and takes ~14 s on 16 threads, ~27 s on 4 fast cores and
// ~45 s on 4 slow ones (measured), so it never runs on the page's thread; the wasm reads the chain
// with a SYNCHRONOUS XMLHttpRequest, which only workers allow. One proof per worker: proveDerive
// starts one and terminates it after the proof (the wasm memory never shrinks).
//
// In:  { rpcUrl, chainId, deployment, calldata, block, programHash, threads, failures? }
//      (failures: the BroadcastChannel on which a prover thread that dies says so)
// Out: { type: "log", line } … then { type: "done", proof, json, envelope, ms, memoryBytes,
//      heapPeakBytes, threads } or { type: "error", message, memoryBytes }
// The threaded build (`pkg-threads`: rayon on Web Workers over a shared wasm memory) is the only
// one: it needs SharedArrayBuffer, i.e. a cross-origin isolated page.
import { MAX_THREADS, NOT_ISOLATED } from "./common.js";
const scope = self;
let wasm = null;
/** The memory the prover's threads share. A proof fills about 2.2 GB of it; it is asked for with all
 *  of wasm32's 4 GB of address space, or with less where the browser can't set that much aside. */
function sharedMemory() {
    let refused;
    for (const maximum of [65536, 49152, 40960]) {
        try {
            // 16 MiB at first: more than the module says it needs, which it may be given
            return new WebAssembly.Memory({ initial: 256, maximum, shared: true });
        }
        catch (e) {
            refused = e;
        }
    }
    throw new Error(`out of memory: ${refused.message}`);
}
scope.onmessage = async (e) => {
    const job = e.data;
    // what stopped the prover: it says so on the log, then traps (the trap itself says nothing)
    let stopped;
    const log = (line) => {
        if (/^(panic|out of memory)/.test(line))
            stopped = line;
        scope.postMessage({ type: "log", line });
    };
    const t0 = performance.now();
    try {
        if (wasm)
            throw new Error("one proof per worker: start a new worker");
        const cores = navigator.hardwareConcurrency || MAX_THREADS;
        if (!scope.crossOriginIsolated)
            throw new Error(NOT_ISOLATED);
        const threads = Math.max(1, Math.min(job.threads | 0 || cores, MAX_THREADS, cores));
        const pkg = new URL("./pkg-threads/typhoon_evm_prover_wasm.js", import.meta.url).href;
        const m = (await import(/* @vite-ignore */ /* webpackIgnore: true */ pkg));
        await m.default({ memory: sharedMemory() });
        if (job.failures)
            m.tellFailures(job.failures);
        await m.initThreadPool(threads);
        wasm = m;
        log(`wasm loaded: ${threads} threads (asked ${job.threads | 0}, cores ${cores}); loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
        const r = m.proveCall(job.rpcUrl, job.chainId, job.deployment, job.calldata, job.block ?? undefined, job.programHash ?? undefined, log);
        const out = {
            type: "done",
            proof: r.proof,
            json: r.json,
            envelope: r.envelope,
            ms: performance.now() - t0,
            memoryBytes: m.memoryBytes(),
            heapPeakBytes: m.heapBytes()[1],
            threads,
        };
        r.free();
        scope.postMessage(out, [out.proof.buffer, out.envelope.buffer]);
    }
    catch (err) {
        scope.postMessage({ type: "error", message: stopped ?? String(err instanceof Error ? err.message : err), memoryBytes: wasm ? wasm.memoryBytes() : 0 });
    }
};
