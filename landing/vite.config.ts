import { execSync } from "node:child_process"
import { resolve } from "node:path"
import { createServer, defineConfig, type Plugin, type ViteDevServer } from "vite"
import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"

/*
 * One site: the landing at / and the Typhoon app at /app/, on one server and one domain.
 *
 * Dev: `npm run dev` here runs the app's Vite inside this same server (middleware mode, base /app/). No second
 * port, no proxy. Each project keeps its own config and plugins; hot reload works for both.
 * Production: `npm run build` builds the landing into dist/ and the app into dist/app/ (scripts/build-app.mjs);
 * vercel.json serves both from that one output.
 */
const appRoot = resolve(import.meta.dirname, "../app")

function typhoonApp(): Plugin {
  return {
    name: "typhoon-app",
    apply: "serve",
    async configureServer(server) {
      // The app's own pre-steps (copy the skill and docs into app/public).
      execSync("npm run skill && npm run docs", { cwd: appRoot, stdio: "inherit" })

      const app: ViteDevServer = await createServer({
        root: appRoot,
        configFile: resolve(appRoot, "vite.config.ts"),
        base: "/app/",
        appType: "spa",
        server: {
          middlewareMode: true,
          // Share this server's port for the app's hot reload socket, on its own path.
          hmr: { server: server.httpServer ?? undefined, path: "__hmr" },
        },
      })

      // Runs before the landing's own middlewares, so /app/* is always the app.
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "/"
        if (url === "/app" || url.startsWith("/app?")) req.url = "/app/" + url.slice(4)
        if (req.url!.startsWith("/app/")) return app.middlewares(req, res, next)
        next()
      })

      server.httpServer?.once("close", () => void app.close())
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), typhoonApp()],
})
