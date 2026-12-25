export interface Rpc {
  request(method: string, params: unknown[]): Promise<unknown>
}
export function httpRpc(url: string, opts?: { batchSize?: number }): Rpc
export class PoolReader {
  static at(rpc: Rpc, pool: string | bigint, opts?: { block?: bigint; page?: number }): Promise<PoolReader>
  readonly block: bigint
  viewingPublicKey(user: bigint): Promise<bigint>
  /** Whether each channel is open, by its `channelMarker`. */
  channelMarkers(markers: bigint[]): Promise<boolean[]>
}
/** What `owner` can spend of `token` in the pool: its unspent notes, read with its viewing key `k`. */
export function spendableBalance(r: PoolReader, owner: bigint, k: bigint, token: bigint): Promise<bigint>
export function publicViewingKey(k: bigint): bigint
/** The key of the channel `sender` -> `recipient`; `k` is the sender's private viewing key. */
export function channelKey(sender: bigint, k: bigint, recipient: bigint, recipientViewingKey: bigint): bigint
/** What the pool marks when the channel `sender` -> `recipient` opens. */
export function channelMarker(sender: bigint, recipient: bigint, channelKey: bigint, recipientViewingKey: bigint): bigint
/** `k` itself when it is a valid private viewing key (0 < k < half the Stark curve order). */
export function viewingKeyScalar(k: bigint): bigint
export function randomFelt(): bigint
export function randomNoteSalt(): bigint

export interface EvmSigner {
  address: string
  signMessage(message: Uint8Array): Promise<string>
}
export interface Eip1193 {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}
/** A browser wallet: signs a derive's authorization hash with personal_sign. */
export function eip1193Signer(provider: Eip1193, address: string): EvmSigner

export type OwnerDerive =
  | { name: "register_viewing_key"; params: { user: bigint; pvk: bigint; auditR: bigint; selfChannelR: bigint; outgoingSalt: bigint } }
  | { name: "deposit"; params: { owner: bigint; pvk: bigint; token: bigint; amount: bigint; noteSalt: bigint; subchannelSalt: bigint } }
  | {
      name: "private_transfer"
      params: {
        sender: bigint
        recipient: bigint
        pvk: bigint
        token: bigint
        amount: bigint
        r: bigint
        outgoingSalt: bigint
        subchannelSalt: bigint
        recipientNoteSalt: bigint
        changeNoteSalt: bigint
      }
    }
/** The hints at one block, the signer's authorization and the derive's calldata on the pool. */
export function prepareDerive(
  i: OwnerDerive & { rpc: Rpc; pool: string | bigint; chainId?: bigint; block?: bigint; signer: EvmSigner }
): Promise<{ calldata: string; block: bigint; chainId: bigint; authorizationHash: bigint; authId: bigint }>
/** The pool's answer to the derive at `block`: a wrong hint or a refusal reverts here first. */
export function previewDerive(rpc: Rpc, pool: string | bigint, calldata: string, block?: bigint): Promise<bigint[]>
export function revertReason(data: unknown): string | undefined
