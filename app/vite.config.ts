import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { type Plugin, defineConfig } from "vite"

import { brambleWallet } from "./bramble-wallet.ts"

// The BNB prover needs SharedArrayBuffer, which a browser gives only a cross-origin isolated page.
// Only the prover window and its files are isolated (as landing/vercel.json serves them): the app
// itself is not, so Starknet wallet pop-ups keep working.
const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" }
function isolatedProver(): Plugin {
  const headers = (req: { url?: string }, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    const path = (req.url ?? "").split(/[?#]/)[0]
    if (/(^|\/)prove\.html$|\/prover\//.test(path)) for (const [k, v] of Object.entries(ISOLATION)) res.setHeader(k, v)
    next()
  }
  return {
    name: "typhoon-isolated-prover",
    configureServer: (server) => void server.middlewares.use(headers),
    configurePreviewServer: (server) => void server.middlewares.use(headers),
  }
}

// https://vite.dev/config/
export default defineConfig({
  // On the Typhoon site the app lives at /app/: landing/vite.config.ts (dev) and landing/scripts/build-app.mjs
  // (production) run it with base "/app/". Run on its own here, it serves at the root.
  base: process.env.TYPHOON_APP_BASE || "/",
  plugins: [react(), tailwindcss(), brambleWallet(), isolatedProver()],
  // prove.html: the BNB prover window (src/prove-page.ts), the only cross-origin isolated page.
  build: { rollupOptions: { input: { main: resolve(import.meta.dirname, "index.html"), prove: resolve(import.meta.dirname, "prove.html") } } },
  // get-starknet's bundle has no imports: served as is in development too, so brambleWallet() applies.
  optimizeDeps: { exclude: ["@starknet-io/get-starknet"] },
  resolve: {
    alias: [
      { find: "@", replacement: resolve(import.meta.dirname, "./src") },
      // The STRK20 SDK's `/testing` entry also loads its devnet and screening-signer helpers,
      // which use Node's Buffer and blank the page in a browser. The Funding page needs only
      // its pool reader (ContractDiscoveryProvider), so the browser build takes that one file.
      // Node (scripts/fund-sepolia.ts) still imports the real `/testing`.
      {
        find: /^@starkware-libs\/starknet-privacy-sdk\/testing$/,
        replacement: resolve(
          import.meta.dirname,
          "./node_modules/@starkware-libs/starknet-privacy-sdk/dist/internal/contract-discovery.js"
        ),
      },
    ],
    // @typhoon/sdk is a symlink to ../sdk, whose own node_modules has another copy of
    // starknet.js: bundle one copy, so `instanceof RpcProvider` holds across the SDK and the app.
    dedupe: ["starknet"],
  },
})
