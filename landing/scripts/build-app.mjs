// Builds the Typhoon app into the landing's output at dist/app/, served at /app/ on the same site.
import { execSync } from "node:child_process"
import { resolve } from "node:path"
import { build } from "vite"

const here = import.meta.dirname
const appRoot = resolve(here, "../../app")

execSync("npm run skill && npm run docs && npx tsc -b", { cwd: appRoot, stdio: "inherit" })

await build({
  root: appRoot,
  configFile: resolve(appRoot, "vite.config.ts"),
  base: "/app/",
  build: { outDir: resolve(here, "../dist/app"), emptyOutDir: true },
})
