import App from "./App"

/** The landing owns every path except /app/*, which is the Typhoon app on this same site (vite.config.ts in dev,
 *  dist/app in production). Unknown paths fall back to the landing. */
export function Router() {
  const path = window.location.pathname
  if (path !== "/" && path !== "/index.html") window.history.replaceState(null, "", "/" + window.location.search + window.location.hash)
  return <App />
}
