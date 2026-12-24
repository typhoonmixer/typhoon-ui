export interface Rpc {
  request(method: string, params: unknown[]): Promise<unknown>
}
export function httpRpc(url: string, opts?: { batchSize?: number }): Rpc
export class PoolReader {
  static at(rpc: Rpc, pool: string | bigint, opts?: { block?: bigint; page?: number }): Promise<PoolReader>
  viewingPublicKey(user: bigint): Promise<bigint>
}
/** What `owner` can spend of `token` in the pool: its unspent notes, read with its viewing key `k`. */
export function spendableBalance(r: PoolReader, owner: bigint, k: bigint, token: bigint): Promise<bigint>
export function publicViewingKey(k: bigint): bigint
