// Real Sepolia run of the app's one-click agent creation (store.tsx `createVault`), with the e2e
// deployer standing in for the browser wallet: the keys from its signature, ONE wallet
// transaction (create_vault + STRK for the gas account, fund.ts `createAgentCalls`), then private
// payments turned on (fund.ts `registerVault` with `readyFrom`), and the pool checked. Counts the
// wallet prompts. Needs the prover service (e2e/sepolia: npm run prover) and these variables.
// Prints no keys.
//   CREATE_RPC_URL=... CREATE_REGISTRY=0x... CREATE_POOL=0x... [CREATE_PROVER_URL=...] \
//   DEPLOYER_KEY=... DEPLOYER_ADDR=... node scripts/create-agent-sepolia.ts
import {
  STRK_TOKEN,
  TyphoonReader,
  confirmTransaction,
  forVault,
  getPoolFee,
  getPoolPublicKey,
  signVaultKeySeed,
  submitterStatus,
  vaultKeysFromSeed,
} from "../src/lib/typhoon/core/index.ts"
import { Account, RpcProvider } from "starknet"
import {
  createAgentCalls,
  gasTopUp,
  registerVault,
  tokenBalance,
} from "../src/lib/typhoon/fund.ts"

const rpcUrl = process.env.CREATE_RPC_URL!
const registry = BigInt(process.env.CREATE_REGISTRY!)
const pool = BigInt(process.env.CREATE_POOL!)
const provider = new RpcProvider({ nodeUrl: rpcUrl })
const owner = new Account({
  provider,
  address: process.env.DEPLOYER_ADDR!,
  signer: process.env.DEPLOYER_KEY!,
})
const prompts = { signatures: 0, transactions: 0 }
const wallet = {
  address: owner.address,
  execute: (calls: Parameters<Account["execute"]>[0]) => {
    prompts.transactions++
    return owner.execute(calls)
  },
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  signMessage: (td: any) => {
    prompts.signatures++
    return owner.signMessage(td)
  },
}
const started = Date.now()
const at = () => `[${Math.round((Date.now() - started) / 1000)}s]`
const reader = new TyphoonReader(provider, registry)
const ownerAddr = BigInt(owner.address)

const index = Number(await reader.getVaultCount(ownerAddr))
console.log(at(), "vault index", index)
// Keys: the first vault signs twice; for another, the app signs once and checks against vault 0.
const seed = await signVaultKeySeed(
  wallet as never,
  { chainId: "SN_SEPOLIA", registry: `0x${registry.toString(16)}`, owner: ownerAddr },
  { confirm: index === 0 }
)
const keys = vaultKeysFromSeed(forVault(seed, index), 0n)
const [fee, gas] = await Promise.all([
  getPoolFee(provider, pool),
  submitterStatus(provider, keys.submitterAddress),
])
const topUp = gasTopUp(gas.strkBalance, fee)
const strk = await tokenBalance(provider, BigInt(STRK_TOKEN), ownerAddr)
console.log(at(), "pool fee (STRK wei)", fee.toString(), "top-up", topUp.toString(), "owner STRK ok", strk >= topUp)
const calls = createAgentCalls({
  registry,
  vaultIndex: index,
  viewingPublicKey: keys.viewingPublicKey,
  agentPublicKey: keys.agentPublicKey,
  submitterAddress: keys.submitterAddress,
  gasTopUp: topUp,
})
const { transaction_hash } = await wallet.execute(calls)
const receipt = (await confirmTransaction(provider, transaction_hash)) as unknown as {
  block_number: number
}
console.log(at(), "created in block", receipt.block_number, "tx", transaction_hash)
const vault = (await reader.getVaults(ownerAddr))[index]
console.log(at(), "vault", `0x${vault.toString(16)}`)
const hash = await registerVault({
  provider,
  rpcUrl,
  wallet,
  chainId: "SN_SEPOLIA",
  pool,
  vault,
  viewingKey: keys.viewingKey,
  submitterPrivateKey: keys.submitterPrivateKey,
  submitterAddress: keys.submitterAddress,
  proverUrl: process.env.CREATE_PROVER_URL ?? "http://127.0.0.1:8090",
  readyFrom: receipt.block_number,
  onStep: (s) => console.log(at(), JSON.stringify(s)),
})
const registered = await getPoolPublicKey(provider, pool, vault)
console.log(at(), "settle", hash)
console.log(
  "RESULT registered:",
  registered === keys.viewingPublicKey,
  "wallet prompts:",
  JSON.stringify(prompts)
)
