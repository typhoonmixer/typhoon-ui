// Which prover each command uses: the real cli.js, run as a process, with the agent, the STRK20 SDK
// and the provers replaced by stubs that record what they are asked for.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const scripts = fileURLToPath(new URL("../typhoon-agentic-wallet/scripts/", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "typhoon-routing-"));
const hooks = join(dir, "hooks.mjs");

writeFileSync(hooks, `
import { registerHooks } from "node:module";
const real = (f) => ${JSON.stringify(pathToFileURL(scripts).href)} + f + "?real";
const stubs = {
  "agent.js": \`
    export const staleInputsFrom = () => undefined;
    export class OwnChannelMissingError extends Error {}
    export class OwnChannelUnconfirmedError extends Error { transactionHash = "0xc"; }
    export const createAgentPrivateTransfers = (_c, _a, o) => ({ prover: o.provingProvider.kind ?? "hosted", screeningUrl: o.provingProvider.screeningUrl });
    const used = (what, deps) => { console.error("PROVED " + what + " " + deps.privateTransfers.prover + (deps.privateTransfers.screeningUrl ? "+screening" : "")); return { transactionHash: "0x1" }; };
    export class TyphoonAgent {
      vault = 0x5n;
      async provingBlock() { return 100n; }
      async status() { return { provingBlock: 100n }; }
      async settledStatus() { return { provingBlock: 100n }; }
      plan(_s, intent) { return { payment: {}, intent }; }
      async checkGuardrails() {}
      async checkProtocol() {}
      async privatePaymentsOn() { return false; }
      async resolveRecipient(to) { return { address: BigInt(to) }; }
      reservationOf() { return { noteId: 1n, bridge: { mintRecipient: 2n, amount: 3n, maxFee: 1n, minFinalityThreshold: 2000n } }; }
      async execute(intent, deps) {
        if (process.env.OWN_CHANNEL === "unconfirmed") throw new OwnChannelUnconfirmedError("what you asked for was not sent");
        if (process.env.OWN_CHANNEL === "opened") this.ownChannelTransaction = "0xc";
        return { ...used(intent.kind, deps), plan: { payment: {} } };
      }
      async register(deps) { return used("register", deps); }
      async release(_r, deps) { return used("release", deps); }
      async claim(_i, deps) { return used("claim", deps); }
      async shadowCall(_i, deps) { return { ...used("shadow-call", deps), account: 1n, noteIds: [1n] }; }
    }\`,
  "chain.js": \`export * from "\${real("chain.js")}"; export const getPoolPublicKey = async (_p, _q, who) => BigInt(who) === 0x999n ? 0n : 7n;\`,
  "rpc.js": \`export const rpcProvider = () => ({
      getChainId: async () => "0x534e5f4d41494e", callContract: async () => ["0x1"],
      getBlock: async () => ({ timestamp: 1, block_number: 200 }), getBlockNumber: async () => 200,
      getTransactionReceipt: async () => ({ block_number: 1 }), getClassHashAt: async () => "0x1" });\`,
  "local-prover.js": \`export class LocalProofProvider { constructor(o) { this.kind = "local"; this.screeningUrl = o.screeningUrl; } }
    export const sha256File = () => process.env.TYPHOON_PROVER_SHA256;\`,
  "paymaster-prover.js": \`export { ScreenedProofError } from "\${real("paymaster-prover.js")}"; export class PaymasterProofProvider { kind = "paymaster"; }\`,
  "protocols.js": \`export * from "\${real("protocols.js")}";
    export const bridgeOut = async () => ({ kind: "bridge-out", chain: "base", mintRecipient: 2n, amount: 3n, maxFee: 1n });
    export const bridgeInClaim = async () => ({ kind: "claim", chain: "base", minted: 3n });\`,
  "shadow.js": \`export * from "\${real("shadow.js")}"; export const shadowAccountState = async () => ({ address: 1n, deployed: true, balances: [] });\`,
  "sdk": \`export const createPrivateTransfers = 0, Open = 0; export class ProvingServiceError extends Error {} export class ProvingServiceProofProvider {}\`,
};
registerHooks({
  resolve(spec, ctx, next) {
    const sdk = "@starkware-libs/starknet-privacy-sdk";
    const name = spec === sdk ? "sdk" : spec.replace(/^\\.\\//, "");
    if (Object.hasOwn(stubs, name) && !spec.includes("?")) return { url: "stub:" + name, shortCircuit: true };
    return next(spec, ctx);
  },
  load(url, ctx, next) {
    if (url.startsWith("stub:")) return { format: "module", source: stubs[url.slice(5)], shortCircuit: true };
    return next(url, ctx);
  },
});
`);

let server, base, health;
before(async () => {
  server = createServer((_req, res) => res.end(JSON.stringify(health)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

async function run(args, extra = {}, answer = { proving: true, proofsLeftToday: 10 }) {
  health = answer;
  const env = {
    PATH: process.env.PATH, HOME: dir, TYPHOON_RPC_URL: base, TYPHOON_CHAIN_ID: "SN_MAIN", TYPHOON_REGISTRY: "0x1", TYPHOON_POOL: "0x2",
    TYPHOON_VAULT: "0x5", TYPHOON_VIEWING_KEY: "0x3", TYPHOON_AGENT_KEY: "0x4", TYPHOON_PAYMASTER_URL: base, TYPHOON_DISCOVERY_URL: base,
    TYPHOON_PROVER_BINARY: process.execPath, TYPHOON_PROVER_SHA256: "ab".repeat(32), ...extra,
  };
  const child = spawn(process.execPath, ["--import", pathToFileURL(hooks).href, join(scripts, "cli.js"), ...args], { env });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (err += d));
  await new Promise((r) => child.on("close", r));
  const proved = [...err.matchAll(/^PROVED (.+)$/gm)].map((m) => m[1]);
  return { proved, result: out ? JSON.parse(out) : undefined, err };
}

const USDC = "0x33068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb";
const pay = ["--token", USDC, "--to", "0x77", "--amount", "5"];
const interact = ["interact", "--adapter", "0x9", "--token-in", "0x1", "--amount", "5", "--token-out", "0x2", "--min-out", "1", "--calldata", "NOTE_ID"];
const bridge = ["--chain", "base", "--to", `0x${"11".repeat(20)}`, "--amount", "5"];
const calls = ["shadow-call", "--app", "x", "--calls", '[{"to":"0x1","entrypoint":"approve","calldata":[]}]'];
const REMOTE = [
  [["register"], ["register"]],
  [["withdraw", ...pay], ["withdraw"]],
  [interact, ["interact"]],
  [["bridge-out", ...bridge], ["bridge-out", "release"]],
  [["bridge-release", ...bridge, "--note", "0x1", "--max-fee", "1"], ["release"]],
  [["claim", "--chain", "base", "--tx", "0x1"], ["claim"]],
  [["shadow-fund", "--app", "x", "--token", USDC, "--amount", "5"], ["shadow-fund"]],
  [calls, ["shadow-call"]],
  [[...calls, "--collect", USDC], ["shadow-call"]],
];

test("a transfer to an address in the pool is proven by the local prover, whatever the paymaster's budget", async () => {
  const { proved, result, err } = await run(["transfer", ...pay], {}, { proving: false, proofsLeftToday: 0 });
  assert.equal(result?.ok, true, JSON.stringify(result) + err);
  assert.deepEqual(proved, ["transfer local"]);
});

test("a transfer to an address outside the pool is refused before anything is proven", async () => {
  const { proved, result } = await run(["transfer", "--token", USDC, "--to", "0x999", "--amount", "5"]);
  assert.deepEqual([result.code, result.final, proved], ["TY_RECIPIENT_NOT_IN_POOL", true, []]);
});

for (const [args, kinds] of REMOTE) {
  const name = args[0] + (args.includes("--collect") ? " --collect" : "");
  test(`${name}: proven by the paymaster, never by the local prover, and refused without the proofs it needs`, async () => {
    const done = await run(args);
    assert.equal(done.result?.ok, true, JSON.stringify(done.result) + done.err);
    assert.deepEqual(done.proved, kinds.map((k) => `${k} paymaster`));
    const short = await run(args, {}, { proving: true, proofsLeftToday: kinds.length - 1 });
    assert.deepEqual([short.result.code, short.result.final, short.proved], ["STARKSCAN_BUDGET", true, []]);
    const off = await run(args, {}, { proving: false });
    assert.deepEqual([off.result.code, off.result.final, off.proved], ["TY_SCREENING_UNAVAILABLE", true, []]);
  });
}

test("a human's own prover or screening service is still used", async () => {
  assert.deepEqual((await run(["withdraw", ...pay], { TYPHOON_PROVER_URL: base }, {})).proved, ["withdraw hosted"]);
  assert.deepEqual((await run(["withdraw", ...pay], { TYPHOON_SCREENING_URL: base }, {})).proved, ["withdraw local+screening"]);
  assert.deepEqual((await run(["transfer", ...pay], { TYPHOON_SCREENING_URL: base }, {})).proved, ["transfer local"]);
});

test("a command that first opened the vault's own channel says what that transaction was", async () => {
  const plain = (await run(["transfer", ...pay])).result;
  assert.equal(plain.ownChannel, undefined);
  const { result } = await run(["transfer", ...pay], { OWN_CHANNEL: "opened" });
  assert.deepEqual([result.ok, result.transactionHash, result.ownChannel.transactionHash, result.ownChannel.paid], [true, "0x1", "0xc", "nobody"]);
  // Its result unread: nothing was paid, and the same command can be run again.
  const unread = await run(["transfer", ...pay], { OWN_CHANNEL: "unconfirmed" });
  assert.deepEqual([unread.result.ok, unread.result.code, unread.result.final, unread.result.ownChannelTransaction, unread.proved], [false, "OWN_CHANNEL_UNCONFIRMED", false, "0xc", []]);
  assert.match(unread.result.next, /nothing was paid.*run the same command again/);
});
