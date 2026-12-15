// Real Sepolia run of the Funding page's code path (src/lib/typhoon/fund.ts), with an e2e test
// owner standing in for the browser wallet. Needs the e2e deployment and a finished run, the prover
// service (e2e/sepolia: npm run prover) and FUND_RPC_URL. Prints no keys.
//   FUND_RPC_URL=... FUND_RUN=<run id> node scripts/fund-sepolia.ts
import { readFileSync } from "node:fs"
import { Account, RpcProvider } from "starknet"
import { fundVault, tokenBalance } from "../src/lib/typhoon/fund.ts"

const reviver = (_k: string, v: unknown) =>
  v &&
  typeof v === "object" &&
  typeof (v as { $big?: string }).$big === "string"
    ? BigInt((v as { $big: string }).$big)
    : v
const STATE = new URL("../../e2e/sepolia/.state/", import.meta.url)
const dep = JSON.parse(
  readFileSync(new URL("deployment.json", STATE), "utf8"),
  reviver
)
const run = JSON.parse(
  readFileSync(
    new URL(`run-${process.env.FUND_RUN}/state.json`, STATE),
    "utf8"
  ),
  reviver
)
const rpcUrl = process.env.FUND_RPC_URL!
const provider = new RpcProvider({ nodeUrl: rpcUrl })
const owner = new Account({
  provider,
  address: run.accounts.owner.address,
  signer: `0x${run.accounts.owner.key.toString(16)}`,
})
const vault = BigInt(run.vault.vault)
const token = BigInt(dep.tokens.tUSD)
const amount = 10n ** 18n // 1 tUSD
const pool = BigInt(dep.pool)
const vaultBefore = await tokenBalance(provider, token, vault)
const started = Date.now()
const hash = await fundVault({
  provider,
  rpcUrl,
  wallet: {
    address: owner.address,
    execute: (calls) => owner.execute(calls),
    signMessage: (td) => owner.signMessage(td),
  },
  chainId: "SN_SEPOLIA",
  pool,
  vault,
  viewingKey: run.vault.viewingKey,
  registered: true,
  submitterPrivateKey: run.vault.submitterKey,
  submitterAddress: BigInt(run.vault.submitterAddress),
  proverUrl: process.env.FUND_PROVER_URL ?? "http://127.0.0.1:8090",
  token,
  amount,
  onStep: (s) =>
    console.log(
      `[${Math.round((Date.now() - started) / 1000)}s]`,
      JSON.stringify(s)
    ),
})
const vaultAfter = await tokenBalance(provider, token, vault)
console.log(
  "settle",
  hash,
  "vault public tUSD before/after (wei):",
  vaultBefore.toString(),
  vaultAfter.toString()
)
