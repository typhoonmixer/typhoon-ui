// The Veil EVM SDK, copied from the BNB skill (EVM-next/typhoon-agentic-wallet-evm/vendor/veil):
// the app reads an agent's private balance the way the agent does, and an owner's browser
// prepares its own derives (register its viewing key, deposit, private transfer) for the prover.
export { httpRpc } from "./rpc.js"
export { PoolReader } from "./pool.js"
export { spendableBalance } from "./discovery.js"
export { channelKey, channelMarker, publicViewingKey, viewingKeyScalar } from "./crypto.js"
export { randomFelt, randomNoteSalt } from "./field.js"
export { eip1193Signer } from "./authorization.js"
export { prepareDerive, previewDerive, revertReason } from "./derives.js"
// What guardrails.js hashes with.
export { bytesToBigInt, bytesToHex, keccak256, word } from "./field.js"
export { concatBytes } from "./abi.js"
