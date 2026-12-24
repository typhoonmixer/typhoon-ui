#!/bin/sh
# Regenerates the skill's scripts/trading.js and test/trading.test.mjs from the app's TypeScript:
# app/src/lib/typhoon/core/trading.ts and app/test/trading.test.ts, without their types. Change
# those two files, never the generated ones, then run:
#
#   sh skill/regen-trading.sh
#
# Needs the app's dependencies (app/node_modules, for tsc) and python3.
set -e
R=$(cd "$(dirname "$0")/.." && pwd)
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
mkdir -p "$W/src" "$W/test"
# From an empty directory: tsc refuses files on its command line next to a tsconfig.json.
cd "$W"
"$R/app/node_modules/.bin/tsc" "$R/app/src/lib/typhoon/core/trading.ts" --target es2022 --module esnext \
  --moduleResolution bundler --allowImportingTsExtensions --rewriteRelativeImportExtensions --noCheck \
  --removeComments false --outDir "$W/src" --rootDir "$R/app/src/lib/typhoon/core"
cp "$W/src/trading.js" "$R/skill/typhoon-agentic-wallet/scripts/trading.js"
cp "$R/app/test/trading.test.ts" "$W/test/"
"$R/app/node_modules/.bin/tsc" "$W/test/trading.test.ts" --target es2022 --module esnext \
  --moduleResolution bundler --allowImportingTsExtensions --rewriteRelativeImportExtensions --noCheck \
  --outDir "$W/test/out" >/dev/null 2>&1 || true
python3 - "$W/test/out/trading.test.js" "$R/skill/test/trading.test.mjs" <<'PY'
import sys, re
s = open(sys.argv[1]).read()
s = s.replace('import { poseidonHashMany } from "@scure/starknet";\n', '')
m = re.search(r'import \{([^}]*)\} from "\.\./src/lib/typhoon/core/index\.(ts|js)";', s, re.S)
names = [n.strip() for n in m.group(1).split(',') if n.strip()]
g = [n for n in names if n in ('ONE_X128', 'TyphoonError', 'decodeGuardrails', 'encodeGuardrails')]
t = [n for n in names if n not in g]
imp = ('import { poseidon as poseidonHashMany } from "../typhoon-agentic-wallet/scripts/crypto.js";\n'
       f'import {{ {", ".join(g)} }} from "../typhoon-agentic-wallet/scripts/guardrails.js";\n'
       f'import {{ {", ".join(t)} }} from "../typhoon-agentic-wallet/scripts/trading.js";')
s = s[:m.start()] + imp + s[m.end():]
s = s.replace("// Trading screen's summary.", "// Trading screen's summary. Generated from app/test/trading.test.ts: the skill's trading.js is\n// app/src/lib/typhoon/core/trading.ts without its types.")
# The skill's own: its record reader first, no tests of the app's screens, approvals from approvals.js.
s = 'import { decryptAgentRecord } from "../typhoon-agentic-wallet/scripts/limits.js";\n' + s
a = s.index("// ── The Trading tab's draft")
b = s.index("// ── Approvals:")
s = s[:a] + s[b:]
old = 'import { readApprovals, parseTradeApprovalHash, tradeApprovalLink } from "../src/lib/typhoon/core/index.js";\n'
assert old in s
s = s.replace(old, 'import { readApprovals } from "../typhoon-agentic-wallet/scripts/approvals.js";\n'
                   'import { parseTradeApprovalHash, tradeApprovalLink } from "../typhoon-agentic-wallet/scripts/trading.js";\n')
s = s.replace('await import("../src/lib/typhoon/core/index.js")', 'await import("../typhoon-agentic-wallet/scripts/approvals.js")')
assert '../src/' not in s, 'an import of the app is left'
s += '''test("the agent reads its trading record from its slot", () => {
    assert.throws(() => decryptAgentRecord(1n, 0n, { encState: [], salt: 0n }), /TY_STATE_MALFORMED/);
});
'''
open(sys.argv[2], 'w').write(s)
PY
echo "regenerated skill/typhoon-agentic-wallet/scripts/trading.js and skill/test/trading.test.mjs"
