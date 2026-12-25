// Prepares the Typhoon Agentic Wallet skill for publishing, so an agent told "install the skill
// typhoon-agentic-wallet" can find and install it by name. Nothing is published or pushed: it only
// writes ../publish/:
//
//   publish/typhoon-agentic-wallet/            the public GitHub repo's contents
//     skills/typhoon-agentic-wallet/           the skill, without node_modules/ and without any
//                                            prover binary (50-75 MB each: over ClawHub's 50 MB
//                                            limit). The skill's `install` command downloads the
//                                            one for its OS from github.com/typhoonmixer/
//                                            typhoon-releases (release PROVER_RELEASE in
//                                            scripts/prover-pins.js) and keeps it only if its
//                                            SHA-256 is the pinned one.
//     .claude-plugin/plugin.json             Claude Code plugin manifest
//     .claude-plugin/marketplace.json        Claude Code marketplace listing this one plugin
//     README.md                              how each agent installs it
//
// A git clone in publish/typhoon-agentic-wallet/ is kept (its .git/), so the result can be pushed.
//
//   node skill/pack-publish.mjs

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "typhoon-agentic-wallet";
const REPO = process.env.TYPHOON_SKILL_REPO ?? "typhoonmixer/typhoon-agentic-wallet";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = join(root, "skill", NAME);
const out = join(root, "publish");
const repoDir = join(out, NAME);
const skillOut = join(repoDir, "skills", NAME);

const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
if (!new RegExp(`^name: ${NAME}$`, "m").test(skillMd)) throw new Error(`SKILL.md's name must be ${NAME}`);
const version = /"version":"([^"]+)"/.exec(skillMd)?.[1] ?? "0.0.0";
// SKILL.md quotes it as a JSON string (valid YAML: a plain scalar can't hold ": ").
const rawDescription = /^description: (.+)$/m.exec(skillMd)?.[1] ?? "";
const description = rawDescription.startsWith('"') ? JSON.parse(rawDescription) : rawDescription;

// Everything but the repo's own .git/ is regenerated.
mkdirSync(repoDir, { recursive: true });
for (const entry of readdirSync(repoDir)) if (entry !== ".git") rmSync(join(repoDir, entry), { recursive: true, force: true });
mkdirSync(skillOut, { recursive: true });
// Prover binaries (typhoon-prover-<os>-<arch>[.exe]; not their .licenses.txt) stay out.
const isBinary = (name) => /^typhoon-prover-[a-z0-9]+-[a-z0-9]+(\.exe)?$/.test(name);
cpSync(skillDir, skillOut, {
  recursive: true,
  filter: (src) => !src.includes(`${NAME}/node_modules`) && !/\.bak-/.test(src) && !isBinary(src.split(/[\\/]/).pop()),
});

mkdirSync(join(repoDir, ".claude-plugin"), { recursive: true });
writeFileSync(
  join(repoDir, ".claude-plugin", "plugin.json"),
  `${JSON.stringify({ name: NAME, version, description, author: { name: "Typhoon" }, license: "MIT", homepage: `https://github.com/${REPO}`, keywords: ["starknet", "privacy", "agent-wallet", "payments"] }, null, 2)}\n`,
);
// The listing icon (square PNG, 512 px): the Typhoon logo the app uses.
cpSync(join(root, "app", "public", "logo.png"), join(repoDir, ".claude-plugin", "icon.png"));
writeFileSync(
  join(repoDir, "LICENSE"),
  `MIT License

Copyright (c) 2026 Typhoon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

The vendored StarkWare SDK (skills/${NAME}/vendor/) keeps its own ISC license, inside its archive.
The local prover, downloaded by \`install\` from github.com/typhoonmixer/typhoon-releases, is
published there with the licenses of its components (typhoon-prover-linux-x64.licenses.txt).
`,
);
writeFileSync(
  join(repoDir, ".claude-plugin", "marketplace.json"),
  `${JSON.stringify({ name: "typhoon", owner: { name: "Typhoon" }, description: "Typhoon: private, guardrailed wallets for AI agents on Starknet.", plugins: [{ name: NAME, source: "./", description }] }, null, 2)}\n`,
);
writeFileSync(
  join(repoDir, "README.md"),
  `# Typhoon Agentic Wallet (\`${NAME}\`)

An agent skill: private payments on Starknet for AI agents, under spending rules the human owner
sets in the Typhoon app. The human only tells their agent: **"install the skill ${NAME}"**.
The agent then installs it, sets itself up, and asks the human for one thing: its setup file
from the Typhoon app.

## For agents: how to install this skill

Use whichever your runtime supports, then follow the skill's **First-time setup** section:

- Any agent with Node.js (Claude Code, Codex, Cursor, OpenCode, Gemini CLI and others):
  \`npx skills add ${REPO} --skill ${NAME} -g -y\`
- OpenClaw: \`openclaw skills install git:${REPO}\` (or from ClawHub: \`openclaw skills install ${NAME}\`)
- Claude Code plugin: \`/plugin marketplace add ${REPO}\`, then \`/plugin install ${NAME}@typhoon\`
- Manually: copy \`skills/${NAME}/\` into your skills folder (for Claude Code,
  \`~/.claude/skills/${NAME}/\`).

Then, from the skill's folder: \`node scripts/typhoon-agent.mjs install\`.
`,
);

// ---------------------------------------------------------------------------------------------
// The Claude plugin directory build (directory/typhoon-agentic-wallet/): text only. The directory
// accepts scripts, lockfiles and the Bash tool only from Verified organizations, so this plugin
// holds a SKILL.md that, at first-time setup, has the agent download the full skill (the folder
// above, as one archive in typhoonmixer/typhoon-releases), check its pinned SHA-256 and install
// it in ~/.typhoon/. It is its own repository (typhoonmixer/typhoon-claude-plugin, plugin at the
// root): the portal reads the whole repository, and this one holds no scripts.
const RELEASES = "https://github.com/typhoonmixer/typhoon-releases/releases/download";
// A reproducible archive: same files, same bytes (sorted, fixed times and owners, gzip -n).
const tarName = `typhoon-agentic-wallet-skill-${version}.tar.gz`;
const tarBytes = execFileSync("sh", ["-c",
  `tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner --format=gnu -C "${join(repoDir, "skills")}" -cf - ${NAME} | gzip -n -9`],
  { maxBuffer: 1 << 28 });
const tarSha = createHash("sha256").update(tarBytes).digest("hex");
const skillTag = `skill-${version}-${tarSha.slice(0, 12)}`;
const tarUrl = `${RELEASES}/${skillTag}/${tarName}`;
const assetDir = join(out, "release-assets", skillTag);
rmSync(join(out, "release-assets"), { recursive: true, force: true });
mkdirSync(assetDir, { recursive: true });
writeFileSync(join(assetDir, tarName), tarBytes);
writeFileSync(join(assetDir, `${tarName}.sha256`), `${tarSha}  ${tarName}\n`);

const dirPlugin = join(out, "typhoon-claude-plugin");
mkdirSync(dirPlugin, { recursive: true });
for (const entry of readdirSync(dirPlugin)) if (entry !== ".git") rmSync(join(dirPlugin, entry), { recursive: true, force: true });
mkdirSync(join(dirPlugin, ".claude-plugin"), { recursive: true });
mkdirSync(join(dirPlugin, "skills", NAME), { recursive: true });
cpSync(join(repoDir, "LICENSE"), join(dirPlugin, "LICENSE"));
cpSync(join(repoDir, ".claude-plugin", "icon.png"), join(dirPlugin, ".claude-plugin", "icon.png"));
writeFileSync(
  join(dirPlugin, ".claude-plugin", "plugin.json"),
  `${JSON.stringify({ name: NAME, version, description, author: { name: "Typhoon" }, license: "MIT", homepage: `https://github.com/${REPO}`, keywords: ["starknet", "privacy", "agent-wallet", "payments"] }, null, 2)}\n`,
);
const home = "~/.typhoon";
const installed = `${home}/${NAME}`;
writeFileSync(
  join(dirPlugin, "skills", NAME, "SKILL.md"),
  `---
name: ${NAME}
description: ${JSON.stringify(description)}
---

# Typhoon Agentic Wallet

Private payments, swaps, staking and lending on Starknet for you, the agent, from a Typhoon
vault, under spending rules (guardrails) your human owner sets in the Typhoon app. Every
transaction's STARK proof enforces those rules, so nothing can move outside them.

This plugin is the skill's installer. The skill itself (its commands, written in JavaScript for
Node.js) is published as one archive in Typhoon's public releases, with its SHA-256 pinned below.
You install it once, in \`${installed}\`, and from then on you follow that folder's SKILL.md.

## Every request

If \`${installed}/SKILL.md\` exists, read it and follow it for the request: it holds every command,
the rules you must keep, and what to tell your human. Run its commands from \`${installed}\`.
If it does not exist, do the first-time setup below first.

## First-time setup (do it yourself)

Your human only asked you to install this. Do every step yourself; ask your human only for the
setup file (step 4). Node.js 24 or later is needed: if \`node --version\` is older or missing,
install it yourself (for example with nvm) first.

1. **Download** the skill archive (${(tarBytes.length / 1024).toFixed(0)} KB):
   ${tarUrl}
2. **Check** that its SHA-256 is exactly
   \`${tarSha}\`
   If it is not, delete it, stop, and tell your human the download could not be verified.
3. **Unpack** it into \`${home}\` (it holds the folder \`${NAME}\`), replacing an older copy, then
   install it.

   Linux or macOS:

   \`\`\`sh
   mkdir -p ${home} && cd ${home}
   curl -fsSLO ${tarUrl}
   echo "${tarSha}  ${tarName}" | shasum -a 256 -c -
   rm -rf ${NAME} && tar -xzf ${tarName} && rm ${tarName}
   cd ${NAME} && node scripts/typhoon-agent.mjs install
   \`\`\`

   Windows (PowerShell):

   \`\`\`powershell
   New-Item -ItemType Directory -Force "$HOME\\.typhoon" | Out-Null; Set-Location "$HOME\\.typhoon"
   Invoke-WebRequest -Uri "${tarUrl}" -OutFile "${tarName}"
   if ((Get-FileHash "${tarName}" -Algorithm SHA256).Hash.ToLower() -ne "${tarSha}") { throw "SHA-256 mismatch: not installed" }
   Remove-Item -Recurse -Force "${NAME}" -ErrorAction SilentlyContinue; tar -xzf "${tarName}"; Remove-Item "${tarName}"
   Set-Location "${NAME}"; node scripts/typhoon-agent.mjs install
   \`\`\`

   \`install\` installs the packages its \`package-lock.json\` pins and downloads the local prover
   for this operating system from the same releases, kept only if its SHA-256 is pinned.
4. **Continue** with "First-time setup" in \`${installed}/SKILL.md\` from its step 2 (Connect):
   your human downloads the agent's setup file from the Typhoon app and you connect it.

## What this skill sends over the network

- Downloads: the skill archive and the prover, from github.com/typhoonmixer/typhoon-releases;
  npm packages from the npm registry.
- Your transactions go to Typhoon's paymaster, which sends them and pays their gas; vault reads
  go to a Starknet JSON-RPC node (the setup file names both).
- The agent's keys come from the setup file your human downloads from the Typhoon app; they stay on
  this machine, except the vault's viewing key: a private transfer to an address already in the
  STRK20 pool is proven locally, and every other transaction is sent, with that key, to Typhoon's
  paymaster, which has it proven by the Starknet Foundation's prover through Starkscan.

## Updating

When this plugin updates, run the first-time setup's steps 1-3 again: they replace the installed
skill with the newly pinned version. Your setup file is kept.
`,
);
writeFileSync(
  join(dirPlugin, "README.md"),
  `# Typhoon Agentic Wallet for Claude

Private, guardrailed payments on Starknet for AI agents. The human owner sets spending rules in the
Typhoon app; the agent pays, swaps, stakes and lends privately within them, and every
transaction's STARK proof enforces the rules.

This plugin installs the skill: on first use, Claude downloads the skill archive from
github.com/typhoonmixer/typhoon-releases, checks the SHA-256 pinned in
\`skills/${NAME}/SKILL.md\`, unpacks it into \`${installed}\` and runs its \`install\`. The full skill's
source is at github.com/${REPO} (\`skills/${NAME}/\`).

Requirements: Node.js 24+, and for proving private transfers locally a 64-bit Linux, macOS or Windows
machine with about 4 GB of free memory.

License: MIT (see LICENSE).
`,
);
console.log(`directory plugin: ${dirPlugin}`);
console.log(`release asset: tag ${skillTag} in typhoonmixer/typhoon-releases: ${join(assetDir, tarName)} (sha256 ${tarSha})`);
console.log(`prepared ${repoDir} (skill ${NAME} ${version}); nothing was published`);
