/* tslint:disable */
/* eslint-disable */

/**
 * Files a prove call returns.
 */
export class Proved {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * `prove_call` only: `u16 header length ‖ RLP header ‖ program ‖ proof`, the bytes
     * `Snip36Verifier.proveSnip36` / `Snip36Loader` take (empty for `prove_fixture`)
     */
    get envelope(): Uint8Array;
    /**
     * `prove_call` only: `u16 header length ‖ RLP header ‖ program ‖ proof`, the bytes
     * `Snip36Verifier.proveSnip36` / `Snip36Loader` take (empty for `prove_fixture`)
     */
    set envelope(value: Uint8Array | number[]);
    /**
     * the public statement JSON (`<step>.json` / `statement.json`)
     */
    json: string;
    /**
     * the STARK proof in the verifier's calldata format (`<step>.proof` / `proof.bin`)
     */
    get proof(): Uint8Array;
    /**
     * the STARK proof in the verifier's calldata format (`<step>.proof` / `proof.bin`)
     */
    set proof(value: Uint8Array | number[]);
}

/**
 * (live heap bytes, peak live heap bytes) since the module started (threaded build: blocks
 * above 1 KiB only).
 */
export function heapBytes(): Float64Array;

export function initThreadPool(num_threads: number): Promise<any>;

/**
 * The wasm linear memory in bytes (its peak so far: it never shrinks).
 */
export function memoryBytes(): number;

/**
 * A derive call on a live EVM chain, proven in the browser: `prove_chain`'s pipeline with the read
 * set discovered from the node (`chain::call_run`; no client fork run).
 *   - `rpc_url`: the chain's JSON-RPC endpoint (a node or a provider that answers `eth_getProof`),
 *     called from this worker with a synchronous XMLHttpRequest — a URL on another origin must
 *     allow CORS (providers do; a node needs e.g. geth's `--http.corsdomain`);
 *   - `chain_id`: the chain's id (number, bigint, or decimal / 0x string). It must be the node's
 *     `eth_chainId` (its first answer) and, if `deployment_json` has one, its `chain_id`. It is
 *     what the on-chain verifier takes from `block.chainid`: the statement's chain id, the OS
 *     config hash (fact 6) and the SNIP-36 message hash, so a proof only verifies on it;
 *   - `deployment_json`: the pool and its universe on that chain (`deployment.json`: `pool`,
 *     `universe`; `chain_id` optional), and in `code` (address → code, optional) what the page has
 *     of their code already, one request less (`chain::Deployment::code`);
 *   - `calldata_hex`: the derive's calldata on the pool; `block`: the base block (undefined: the
 *     node's latest); `program_hash`: the pool's pinned program hash (0x hex), checked before
 *     proving when given.
 *
 * Returns `proof.bin`, `statement.json` (prove_chain's fields + the SNIP-36 facts, the payload and
 * its message hash) and the envelope `Snip36Verifier.proveSnip36` / `Snip36Loader` take.
 */
export function proveCall(rpc_url: string, chain_id: any, deployment_json: string, calldata_hex: string, block: number | null | undefined, program_hash: string | null | undefined, log: Function): Proved;

/**
 * `prove_evm <step>` on in-memory fixtures: `prestates` = every `*.prestate.txt` of the fixture
 * directory (the universe is their union), then the step's `<step>.fullstate.txt`,
 * `<step>.prestate.txt` and `<step>.tx.json`. Returns `<step>.proof` and `<step>.json` byte for
 * byte as `prove_evm` writes them. `log(line)` gets the progress lines.
 */
export function proveFixture(step: string, prestates: Array<any>, fullstate: string, prestate: string, tx_json: string, log: Function): Proved;

export function start(): void;

/**
 * Names the BroadcastChannel a pool thread's failure is told on. The prover then waits for that
 * thread for ever, and its worker with it: only the page can end it. Once per worker.
 */
export function tellFailures(channel: string): void;

export class wbg_rayon_PoolBuilder {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    build(): void;
    mainJS(): string;
    numThreads(): number;
    receiver(): number;
}

export function wbg_rayon_start_worker(receiver: number): void;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly __wbg_get_proved_envelope: (a: number) => [number, number];
    readonly __wbg_get_proved_json: (a: number) => [number, number];
    readonly __wbg_get_proved_proof: (a: number) => [number, number];
    readonly __wbg_proved_free: (a: number, b: number) => void;
    readonly __wbg_set_proved_envelope: (a: number, b: number, c: number) => void;
    readonly __wbg_set_proved_json: (a: number, b: number, c: number) => void;
    readonly __wbg_set_proved_proof: (a: number, b: number, c: number) => void;
    readonly __wbg_wbg_rayon_poolbuilder_free: (a: number, b: number) => void;
    readonly heapBytes: () => [number, number];
    readonly initThreadPool: (a: number) => any;
    readonly memoryBytes: () => number;
    readonly proveCall: (a: number, b: number, c: any, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: any) => [number, number, number];
    readonly proveFixture: (a: number, b: number, c: any, d: number, e: number, f: number, g: number, h: number, i: number, j: any) => [number, number, number];
    readonly start: () => void;
    readonly tellFailures: (a: number, b: number) => void;
    readonly wbg_rayon_poolbuilder_build: (a: number) => void;
    readonly wbg_rayon_poolbuilder_mainJS: (a: number) => any;
    readonly wbg_rayon_poolbuilder_numThreads: (a: number) => number;
    readonly wbg_rayon_poolbuilder_receiver: (a: number) => number;
    readonly wbg_rayon_start_worker: (a: number) => void;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzBuffToBuffCompress: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzBuffToBuffDecompress: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzCompress: (a: number, b: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzCompressEnd: (a: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzCompressInit: (a: number, b: number, c: number, d: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzDecompress: (a: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzDecompressEnd: (a: number) => number;
    readonly LIBBZ2_RS_SYS_v0.1.x_BZ2_bzDecompressInit: (a: number, b: number, c: number) => number;
    readonly memory: WebAssembly.Memory;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_thread_destroy: (a?: number, b?: number, c?: number) => void;
    readonly __wbindgen_start: (a: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput, memory?: WebAssembly.Memory, thread_stack_size?: number }} module - Passing `SyncInitInput` directly is deprecated.
 * @param {WebAssembly.Memory} memory - Deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput, memory?: WebAssembly.Memory, thread_stack_size?: number } | SyncInitInput, memory?: WebAssembly.Memory): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput>, memory?: WebAssembly.Memory, thread_stack_size?: number }} module_or_path - Passing `InitInput` directly is deprecated.
 * @param {WebAssembly.Memory} memory - Deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput>, memory?: WebAssembly.Memory, thread_stack_size?: number } | InitInput | Promise<InitInput>, memory?: WebAssembly.Memory): Promise<InitOutput>;
