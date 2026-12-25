#!/usr/bin/env node
// typhoon-agent: the command the Typhoon Agentic Wallet skill runs (see ../SKILL.md). It needs
// Node.js 24 or later. The agent sets itself up with two commands of its own, so its human never
// runs anything:
//   node scripts/typhoon-agent.mjs install   installs the skill's packages (exactly the locked ones:
//                                             npm ci --ignore-scripts --omit=dev), fetches the local prover if the skill
//                                             came without it (run only if its SHA-256 is the pinned
//                                             one) and checks this machine
//   node scripts/typhoon-agent.mjs connect [--file <path>]
//                                             takes the setup file the human downloaded from the
//                                             Typhoon app (newest typhoon-setup-*.env in Downloads,
//                                             Desktop, home or the current folder, or --file), checks
//                                             it, stores it privately (~/.config/typhoon-agentic-wallet/setup.env, mode
//                                             600) and deletes the downloaded copy. It never prints
//                                             a key.
// Every other command loads that stored setup file, unless TYPHOON_VAULT is already set in the
// environment (a runtime's secret store, or node --env-file).
//
// Typhoon's agent code is in the .js files next to this one; cli.js is the command.

const INSTALL = "npm ci --ignore-scripts --omit=dev";
// `install` downloads the prover for this machine's OS from the typhoon-releases GitHub release
// (prover-pins.js). TYPHOON_PROVER_DOWNLOAD overrides the host; integrity comes from the SHA-256 pin
// in prover-pins.js, not from the host.
const ASK_FOR_FILE =
  "To finish setting me up I need my Typhoon setup file. Please open the Typhoon app, go to Agents, choose me, and click \"Download setup file\". Tell me when it's downloaded. If I run on another computer, send me the file instead of pasting what's inside it.";

function answer(output, exitCode = 0) {
  console.log(JSON.stringify(output, null, 2));
  process.exit(exitCode);
}

/** Answers as every command does, with what to do: nothing can run until it is fixed. */
function notInstalled(reason) {
  answer({ ok: false, code: "NOT_INSTALLED", fix: "node scripts/typhoon-agent.mjs install", reason, final: true }, 1);
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
if (nodeMajor < 24) {
  notInstalled(`the skill needs Node.js 24 or later (StarkWare's STRK20 SDK requires it); this is ${process.versions.node}. Install Node.js 24 or later yourself (for example with nvm), then run the command again`);
}

const { execFileSync } = await import("node:child_process");
const { createHash } = await import("node:crypto");
const fs = await import("node:fs");
const os = await import("node:os");
const { basename, join, resolve } = await import("node:path");
const { fileURLToPath } = await import("node:url");

const skillDir = fileURLToPath(new URL("..", import.meta.url));
const configBase = process.env.XDG_CONFIG_HOME || join(os.homedir(), ".config");
// The skill was called typhoon-agent-wallet before: an agent set up then keeps its folder.
const legacyConfigDir = join(configBase, "typhoon-agent-wallet");
const configDir =
  process.env.TYPHOON_HOME ||
  (!fs.existsSync(join(configBase, "typhoon-agentic-wallet")) && fs.existsSync(legacyConfigDir)
    ? legacyConfigDir
    : join(configBase, "typhoon-agentic-wallet"));
const setupFile = join(configDir, "setup.env");
const [command, ...args] = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

/** The settings in a setup file (KEY=VALUE lines; comments and blanks skipped), never printed. */
function parseSetup(text) {
  const settings = {};
  let agentName;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const named = /^# For (.+?): vault number \d+/.exec(line);
    if (named) agentName = named[1];
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) settings[m[1]] = m[2].trim();
  }
  return { settings, agentName };
}

const REQUIRED = [
  "TYPHOON_RPC_URL",
  "TYPHOON_CHAIN_ID",
  "TYPHOON_REGISTRY",
  "TYPHOON_POOL",
  "TYPHOON_VAULT",
  "TYPHOON_VIEWING_KEY",
  "TYPHOON_AGENT_KEY",
  "TYPHOON_PAYMASTER_URL",
];
/** This skill's version, and the one published (undefined when GitHub does not answer). */
const VERSION = JSON.parse(fs.readFileSync(join(skillDir, "package.json"), "utf8")).version;
const PUBLISHED = "https://raw.githubusercontent.com/typhoonmixer/typhoon-agentic-wallet/main/skills/typhoon-agentic-wallet/package.json";
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
async function versions() {
  let latest;
  try {
    const res = await fetch(PUBLISHED, { signal: AbortSignal.timeout(5_000) });
    if (res.ok) latest = (await res.json()).version;
  } catch {
    /* offline: only this version is known */
  }
  return {
    version: VERSION,
    latestVersion: latest ?? null,
    ...(latest && newer(latest, VERSION)
      ? { updateAvailable: true, update: "run: npx skills update typhoon-agentic-wallet -g -y, then node scripts/typhoon-agent.mjs install (your setup file and orders are kept)" }
      : { updateAvailable: latest ? false : null }),
  };
}

const problemsOf = (settings) => REQUIRED.filter((k) => !settings[k] || settings[k].startsWith("<"));

async function install() {
  const steps = [];
  try {
    // stdout stays one JSON object: npm's own output goes to stderr.
    // On Windows npm is npm.cmd, which Node runs only through a shell (the arguments are constants).
    execFileSync("npm", INSTALL.split(" ").slice(1), { cwd: skillDir, stdio: ["ignore", 2, 2], shell: process.platform === "win32" });
    steps.push("packages installed");
  } catch (error) {
    answer({ ok: false, code: "INSTALL_FAILED", reason: `${INSTALL} failed in ${skillDir}: ${String(error?.message ?? error).split("\n")[0]}`, final: false }, 1);
  }
  // The prover for this OS only (Linux, macOS on Apple Silicon or Intel, Windows), from the release
  // prover-pins.js names; kept only if its SHA-256 is the pinned one.
  const { PROVER_DOWNLOAD, PROVER_FILES, PROVER_RELEASE, PROVER_SHA256, proverPlatform } = await import("./prover-pins.js");
  const platform = proverPlatform();
  const pin = PROVER_SHA256[platform];
  const file = PROVER_FILES[platform];
  let localProver = false;
  if (!pin || !file) {
    steps.push(`no local prover is built for ${platform} (there are for: ${Object.keys(PROVER_FILES).join(", ")})`);
  } else {
    const binary = join(skillDir, "scripts", file);
    const sha = (path) => createHash("sha256").update(fs.readFileSync(path)).digest("hex");
    if (!fs.existsSync(binary) || sha(binary) !== pin) {
      const host = (process.env.TYPHOON_PROVER_DOWNLOAD || PROVER_DOWNLOAD).replace(/\/$/, "");
      const url = `${host}/${PROVER_RELEASE}/${file}`;
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = Buffer.from(await res.arrayBuffer());
        const got = createHash("sha256").update(bytes).digest("hex");
        if (got !== pin) throw new Error(`its SHA-256 is ${got}, not the pinned ${pin}: not saved`);
        fs.writeFileSync(binary, bytes, { mode: 0o755 });
        steps.push(`local prover for ${platform} downloaded (${file}) and checked`);
      } catch (error) {
        steps.push(`local prover not available (${String(error?.message ?? error)} from ${url})`);
      }
    }
    if (fs.existsSync(binary) && sha(binary) === pin) {
      fs.chmodSync(binary, 0o755);
      localProver = true;
    }
  }
  const gb = (n) => Math.round((n / 2 ** 30) * 10) / 10;
  const machine = {
    platform,
    node: process.versions.node,
    memoryGb: gb(os.totalmem()),
    freeMemoryGb: gb(os.freemem()),
    localProver,
    enoughMemoryToProve: os.freemem() >= 3.5 * 2 ** 30,
  };
  const connected = Boolean(process.env.TYPHOON_VAULT) || fs.existsSync(setupFile);
  answer({
    ok: true,
    installed: true,
    ...(await versions()),
    steps,
    machine,
    connected,
    next: connected
      ? "run: node scripts/typhoon-agent.mjs register, then status"
      : "ask your human for the setup file in plain words (tellHuman), then run: node scripts/typhoon-agent.mjs connect",
    ...(connected ? {} : { tellHuman: ASK_FOR_FILE }),
  });
}

function connect() {
  let source = option("file");
  if (source) {
    source = resolve(source.replace(/^~(?=$|\/)/, os.homedir()));
    if (!fs.existsSync(source)) {
      answer({ ok: false, code: "SETUP_FILE_NOT_FOUND", reason: `no file at ${source}`, tellHuman: ASK_FOR_FILE, final: true }, 1);
    }
  } else {
    const home = os.homedir();
    const folders = [...new Set([join(home, "Downloads"), join(home, "Desktop"), home, process.cwd()])];
    const found = [];
    for (const folder of folders) {
      let names = [];
      try {
        names = fs.readdirSync(folder);
      } catch {
        continue;
      }
      for (const name of names) {
        if (!/^typhoon-setup.*\.env$/i.test(name) && name !== "agent.env") continue;
        const path = join(folder, name);
        try {
          found.push({ path, at: fs.statSync(path).mtimeMs });
        } catch {
          /* gone */
        }
      }
    }
    found.sort((a, b) => b.at - a.at);
    // Files of different vaults: which agent this is is the owner's to say, not the newest file's.
    const files = found.map(({ path }) => {
      const { settings, agentName } = parseSetup(fs.readFileSync(path, "utf8"));
      return { file: path, agentName: agentName ?? null, vault: settings.TYPHOON_VAULT };
    }).filter((f) => f.vault);
    if (new Set(files.map((f) => BigInt(f.vault))).size > 1) {
      answer({
        ok: false,
        code: "SETUP_FILE_CHOICE",
        reason: "there are setup files of more than one Typhoon agent",
        files,
        tellHuman: `I found setup files for more than one of your Typhoon agents: ${[...new Set(files.map((f) => f.agentName ?? "one without a name"))].join(", ")}. Which one am I?`,
        next: "then run: node scripts/typhoon-agent.mjs connect --file <the file of the agent they say>",
        final: true,
      }, 1);
    }
    if (!found.length) {
      answer({ ok: false, code: "NOT_CONNECTED", reason: "no Typhoon setup file found in Downloads, Desktop, home or the current folder", tellHuman: ASK_FOR_FILE, final: true }, 1);
    }
    source = found[0].path;
  }
  const { settings, agentName } = parseSetup(fs.readFileSync(source, "utf8"));
  const missing = problemsOf(settings);
  if (missing.length) {
    answer({
      ok: false,
      code: "SETUP_FILE_INVALID",
      reason: `${basename(source)} is not a complete Typhoon setup file (missing: ${missing.join(", ")})`,
      tellHuman:
        "That file isn't a complete Typhoon setup file. Please open the Typhoon app, go to Agents, choose me, and click \"Download setup file\" again (if my key was removed, create a new key there first).",
      final: true,
    }, 1);
  }
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(configDir, 0o700);
  let previousSetupKeptAt;
  if (fs.existsSync(setupFile) && resolve(source) !== resolve(setupFile)) {
    const now = parseSetup(fs.readFileSync(setupFile, "utf8"));
    const other = now.settings.TYPHOON_VAULT && BigInt(now.settings.TYPHOON_VAULT) !== BigInt(settings.TYPHOON_VAULT);
    if (other && !args.includes("--replace")) {
      answer({
        ok: false,
        code: "DIFFERENT_VAULT",
        reason: "this setup file is for another vault than the one you are connected to; nothing was changed",
        connectedTo: { agentName: now.agentName ?? null, vault: now.settings.TYPHOON_VAULT },
        thisFile: { file: source, agentName: agentName ?? null, vault: settings.TYPHOON_VAULT },
        tellHuman: `I am connected to one of your Typhoon wallets${now.agentName ? ` (${now.agentName})` : ""}, and this setup file is for a different one${agentName ? ` (${agentName})` : ""}. Do you want me to switch to the new one? Money in the old wallet stays there, and I will no longer use it.`,
        next: `only if they say yes: node scripts/typhoon-agent.mjs connect --file '${source}' --replace`,
        final: true,
      }, 1);
    }
    if (other) {
      previousSetupKeptAt = `${setupFile}.${Date.now()}.previous`;
      fs.copyFileSync(setupFile, previousSetupKeptAt);
      fs.chmodSync(previousSetupKeptAt, 0o600);
    }
  }
  fs.copyFileSync(source, setupFile);
  fs.chmodSync(setupFile, 0o600);
  let removed = false;
  if (!args.includes("--keep") && resolve(source) !== resolve(setupFile)) {
    try {
      fs.unlinkSync(source);
      removed = true;
    } catch {
      /* read-only: say so below */
    }
  }
  answer({
    ok: true,
    connected: true,
    agentName: agentName ?? null,
    vault: settings.TYPHOON_VAULT,
    chain: settings.TYPHOON_CHAIN_ID,
    // Wallets on Base for real-world purchases (Laso), one per service: in setup files from the app since 2026-12.
    realWorldWallets: Boolean(settings.TYPHOON_LASO_SEED && !settings.TYPHOON_LASO_SEED.startsWith("<")),
    storedAt: setupFile,
    ...(previousSetupKeptAt ? { previousSetupKeptAt } : {}),
    downloadedCopyDeleted: removed,
    next: "run: node scripts/typhoon-agent.mjs register, then status",
  });
}

/**
 * `rpc --url <address>`: changes only the Starknet node in the setup file, once the new one serves
 * this vault's chain and the storage proofs a private transfer is proven from.
 */
async function changeNode() {
  const url = option("url");
  if (!url || !/^https?:\/\//.test(url)) answer({ ok: false, code: "ERROR", reason: "usage: typhoon-agent rpc --url <the node's https address>", final: true }, 1);
  if (!fs.existsSync(setupFile)) answer({ ok: false, code: "NOT_CONNECTED", reason: "no setup file yet", tellHuman: ASK_FOR_FILE, final: true }, 1);
  const text = fs.readFileSync(setupFile, "utf8");
  const { settings } = parseSetup(text);
  const refuse = (reason) => answer({ ok: false, code: "RPC_UNSUITABLE", reason: `${reason}; the node was not changed`, tellHuman: "That Starknet node address doesn't work for your wallet. Could you send me another one?", final: true }, 1);
  // The address may carry an API key: no error quotes it.
  const ask = async (method, params) => {
    const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
    return res ? res.json().catch(() => ({ error: { message: `HTTP ${res.status}` } })) : { error: { message: "no answer" } };
  };
  const chain = await ask("starknet_chainId", []);
  if (!chain.result) refuse(`it did not answer as a Starknet node (${String(chain.error?.message ?? "no result").replaceAll(url, "the node").slice(0, 120)})`);
  const served = Buffer.from(BigInt(chain.result).toString(16), "hex").toString("latin1");
  if (settings.TYPHOON_CHAIN_ID && served !== settings.TYPHOON_CHAIN_ID) refuse(`it serves ${served}, and this vault is on ${settings.TYPHOON_CHAIN_ID}`);
  const block = await ask("starknet_blockNumber", []);
  const proof = block.result === undefined ? block : await ask("starknet_getStorageProof", { block_id: { block_number: block.result - 10 }, contract_addresses: [settings.TYPHOON_POOL] });
  if (!proof.result) refuse("it does not serve storage proofs, which private transfers need");
  fs.writeFileSync(setupFile, text.replace(/^TYPHOON_RPC_URL=.*$/m, () => `TYPHOON_RPC_URL=${url}`), { mode: 0o600 });
  fs.chmodSync(setupFile, 0o600);
  answer({ ok: true, node: new URL(url).host, chain: served, storageProofs: true, changed: "only the node", next: "run: node scripts/typhoon-agent.mjs status" });
}

if (command === "version") answer({ ok: true, ...(await versions()) });
if (command === "rpc") await changeNode();
if (command === "install") await install();
if (command === "connect") connect();

// Every other command needs the packages and the setup file.
for (const pkg of ["starknet", "@starkware-libs/starknet-privacy-sdk"]) {
  try {
    await import(pkg);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    notInstalled(`the skill's packages are not installed (${String(error.message).split("\n")[0]}). Run once: cd ${skillDir} && ${INSTALL}`);
  }
}
if (!process.env.TYPHOON_VAULT) {
  if (fs.existsSync(setupFile)) {
    process.loadEnvFile(setupFile);
  } else {
    answer({
      ok: false,
      code: "NOT_CONNECTED",
      reason: "no setup file yet: ask your human for it (tellHuman), then run: node scripts/typhoon-agent.mjs connect",
      tellHuman: ASK_FOR_FILE,
      final: true,
    }, 1);
  }
}
// Where cli.js keeps the agent's real-world orders, ledger and Laso sign-in (mode 600 files).
process.env.TYPHOON_CONFIG_DIR = configDir;
try {
  await import("./cli.js");
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND" || !/Cannot find package/.test(String(error.message))) throw error;
  notInstalled(`the skill's packages are not installed (${error.message.split("\n")[0]}). Run once: cd ${skillDir} && ${INSTALL}`);
}
