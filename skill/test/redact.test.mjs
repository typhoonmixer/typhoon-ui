// Output sanitizer (scripts/redact.js): Laso's human-only verification links keep their token,
// while bearer tokens, bare JWTs and JWTs on any other URL stay redacted.
//
//   node --test ../test/*.test.mjs

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { evmAddressOf, lasoSeedOf, serviceWalletKey } from "../typhoon-agentic-wallet/scripts/evm.js";
import { isHumanLink, redactTokens } from "../typhoon-agentic-wallet/scripts/redact.js";
import { runReloadableSetup } from "../typhoon-agentic-wallet/scripts/reloadable.js";

const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_x";
const VERIFY = `https://api.agentcard.sh/kyc/verify?token=${JWT}`;
const REDACTED = "[redacted token]";

test("redactTokens keeps the JWT of HTTPS verification links on laso.finance and agentcard.sh", () => {
    assert.equal(redactTokens(VERIFY), VERIFY);
    assert.equal(redactTokens(`Please enter them directly at ${VERIFY}.`), `Please enter them directly at ${VERIFY}.`);
    assert.equal(redactTokens(`(${VERIFY})`), `(${VERIFY})`);
    const laso = `https://laso.finance/agent/dashboard/verified/card?token=${JWT}`;
    assert.equal(redactTokens(laso), laso);
    const sub = `https://kyc.laso.finance/start?t=${JWT}&x=1`;
    assert.equal(redactTokens(sub), sub);
    const upper = `https://API.AGENTCARD.SH/kyc/verify?token=${JWT}`;
    assert.equal(redactTokens(upper), upper);
    const json = JSON.stringify({ verificationUrl: VERIFY, tellHuman: `Open ${VERIFY}` }, null, 2);
    assert.equal(redactTokens(json), json);
});

test("redactTokens still removes bearer tokens, bare JWTs, id_token fields and JWTs on untrusted URLs", () => {
    for (const text of [
        `Bearer ${JWT}`,
        JWT,
        `{"id_token":"${JWT}"}`,
        `token=${JWT}`,
        `http://api.agentcard.sh/kyc/verify?token=${JWT}`,
        `https://api.agentcard.sh.evil.example/kyc/verify?token=${JWT}`,
        `https://laso.finance.evil.example/?token=${JWT}`,
        `https://evilagentcard.sh/?token=${JWT}`,
        `https://evil.example/?token=${JWT}`,
        `https://evil.example/?next=https://api.agentcard.sh/kyc/verify?token=${JWT}`,
        `https://evil.example/https://api.agentcard.sh/?token=${JWT}`,
        `https://evil.example/#https://api.agentcard.sh/?token=${JWT}`,
        `https://api.agentcard.sh@evil.example/?token=${JWT}`,
        `https://laso.finance:pw@evil.example/?token=${JWT}`,
        `https://user@api.agentcard.sh/kyc/verify?token=${JWT}`,
        `https://evil.example\@api.agentcard.sh/?token=${JWT}`,
        `https://api.agentcard.sh%2eevil.example/?token=${JWT}`,
    ]) {
        const out = redactTokens(text);
        assert.ok(!out.includes(JWT), text);
        assert.ok(out.includes(REDACTED), text);
    }
    // A kept link does not keep a bearer token printed next to it.
    const mixed = redactTokens(`see ${VERIFY} and Bearer ${JWT}`);
    assert.equal(mixed, `see ${VERIFY} and Bearer ${REDACTED}`);
});

test("isHumanLink checks scheme, user info and host boundary", () => {
    assert.equal(isHumanLink("https://api.agentcard.sh/kyc/verify"), true);
    assert.equal(isHumanLink("https://laso.finance/"), true);
    assert.equal(isHumanLink("https://a.b.laso.finance/"), true);
    assert.equal(isHumanLink("http://laso.finance/"), false);
    assert.equal(isHumanLink("https://laso.finance.evil.example/"), false);
    assert.equal(isHumanLink("https://notlaso.finance/"), false);
    assert.equal(isHumanLink("https://laso.finance@evil.example/"), false);
    assert.equal(isHumanLink("not a url"), false);
});

function needsInformationLaso() {
    return {
        call: async (method, path) => {
            const key = `${method} ${path}`;
            if (key === "GET /get-kyc-status")
                return { verified: true };
            if (key === "GET /get-card-issuer-status")
                return { status: "linked" };
            if (key === "GET /get-card-issuer-identity")
                return { shared: true, status: "needs_information", required_fields: ["national_id_number"], verification_url: VERIFY };
            throw new Error(`unexpected Laso call: ${key}`);
        },
    };
}

test("reloadable setup: needs_information keeps verificationUrl and the link in tellHuman through output sanitizing", async () => {
    const out = await runReloadableSetup(needsInformationLaso());
    assert.equal(out.step, "identity-fields");
    assert.equal(out.verificationUrl, VERIFY);
    const printed = JSON.parse(redactTokens(JSON.stringify({ ok: true, ...out }, null, 2)));
    assert.equal(printed.verificationUrl, VERIFY);
    assert.ok(printed.tellHuman.includes(VERIFY));
    assert.match(printed.next, /reloadable setup --fields/);
    assert.ok(printed.tellHuman.indexOf("share them with me here") < printed.tellHuman.indexOf(VERIFY));
});

test("CLI reloadable setup prints the verification link intact (cli.js print path)", async () => {
    const routes = {
        "/get-kyc-status": { verified: true },
        "/get-card-issuer-status": { status: "linked" },
        "/get-card-issuer-identity": { shared: true, status: "needs_information", required_fields: ["national_id_number"], verification_url: VERIFY },
    };
    const server = createServer((req, res) => {
        const body = routes[new URL(req.url, "http://x").pathname];
        res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(body ?? { error: "not found" }));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    try {
        // An isolated config folder (TYPHOON_HOME): never the machine's real setup or Laso sign-in.
        const home = mkdtempSync(join(tmpdir(), "typhoon-redact-"));
        const seed = "12345";
        const address = evmAddressOf(serviceWalletKey(lasoSeedOf(seed), 4));
        writeFileSync(join(home, `laso-session-${address.toLowerCase()}.json`), JSON.stringify({ address, idToken: "stand-in", expiresAt: Date.now() + 3_600_000 }));
        const cli = fileURLToPath(new URL("../typhoon-agentic-wallet/scripts/cli.js", import.meta.url));
        const { stdout } = await promisify(execFile)(process.execPath, [cli, "reloadable", "setup"], {
            env: {
                PATH: process.env.PATH,
                HOME: home,
                TYPHOON_HOME: home,
                TYPHOON_CONFIG_DIR: home,
                TYPHOON_VAULT: "0x1",
                TYPHOON_LASO_SEED: seed,
                TYPHOON_LASO_URL: `http://127.0.0.1:${server.address().port}`,
            },
            timeout: 30_000,
        });
        const printed = JSON.parse(stdout);
        assert.equal(printed.step, "identity-fields");
        assert.equal(printed.verificationUrl, VERIFY);
        assert.ok(printed.tellHuman.includes(VERIFY), printed.tellHuman);
        assert.ok(!stdout.includes(REDACTED));
        assert.match(printed.next, /reloadable setup --fields/);
        assert.match(printed.tellHuman, /Please share them with me here/);
        assert.ok(printed.tellHuman.indexOf("share them with me here") < printed.tellHuman.indexOf(VERIFY));
    }
    finally {
        server.close();
    }
});
