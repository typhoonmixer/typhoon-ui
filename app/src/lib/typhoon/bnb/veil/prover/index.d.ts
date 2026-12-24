/** Whether this page can run the prover (cross-origin isolated: SharedArrayBuffer). */
export function proverAvailable(): boolean
export interface ProveInput {
  rpcUrl: string
  chainId: bigint | number | string
  deployment: string | Record<string, unknown>
  calldata: string
  block?: bigint | number
  programHash?: bigint | string
  proverBase: string | URL
  threads?: number
  signal?: AbortSignal
  onLog?: (line: string) => void
}
export interface Statement {
  chain_id: number
  pool: string
  facts: string[]
  payload: string[]
  [k: string]: unknown
}
export interface Proved {
  envelope: Uint8Array
  statementJson: string
  statement: Statement
  ms: number
}
/** Proves a derive call in a fresh Web Worker; the worker is terminated after the proof. */
export function proveDerive(i: ProveInput): Promise<Proved>
