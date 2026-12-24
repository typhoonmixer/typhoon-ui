// Shared by the page side (index.ts) and the worker (worker.ts), which must not import each other.
/** The thread pool never exceeds this: on 20 hardware threads 16 was the fastest
 *  (veil-evm-prover BROWSER.md §5.1). */
export const MAX_THREADS = 16;
/** The prover's threads share one wasm memory (SharedArrayBuffer), which browsers only give a
 *  cross-origin isolated page. */
export const NOT_ISOLATED = "the prover needs a cross-origin isolated page: serve it with the HTTP headers Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp";
