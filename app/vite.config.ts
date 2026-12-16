import { resolve } from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { brambleWallet } from "./bramble-wallet.ts"

// https://vite.dev/config/
export default defineConfig({
  // On the Typhoon site the app lives at /app/: landing/vite.config.ts (dev) and landing/scripts/build-app.mjs
  // (production) run it with base "/app/". Run on its own here, it serves at the root.
  base: process.env.TYPHOON_APP_BASE || "/",
  plugins: [react(), tailwindcss(), brambleWallet()],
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
