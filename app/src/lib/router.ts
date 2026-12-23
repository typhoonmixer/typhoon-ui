import * as React from "react"

export const PAGES = [
  "overview",
  "agents",
  "vault",
  "guardrails",
  "funding",
  "history",
  "positions",
  "spending",
  "trading",
  "developer",
  "approve",
] as const
export type Page = (typeof PAGES)[number]

/** The panes of the Guardrails page. Default is general. */
export type GuardrailsTab = "general" | "defi" | "real-world" | "trading"

/** The page a location hash points to. A query string (e.g. #/guardrails?tab=defi) is ignored. */
export function parsePage(hash: string): Page {
  const h = hash.replace(/^#/, "")
  // Legacy links from the original app: #agent → agent setup, #human → console.
  if (h === "agent" || h.startsWith("agent?")) return "developer"
  const path = h.replace(/^\//, "").split(/[?#]/, 1)[0]
  // The Agent page became part of Agents (one page for every agent and the selected one's controls).
  if (path === "agent") return "agents"
  return (PAGES as readonly string[]).includes(path) ? (path as Page) : "overview"
}

/** Which Guardrails tab the hash asks for (`#/guardrails?tab=defi`). Anything else is general. */
export function parseGuardrailsTab(hash: string): GuardrailsTab {
  const i = hash.indexOf("?")
  const tab = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : "").get("tab")
  return tab === "defi" || tab === "real-world" || tab === "trading" ? tab : "general"
}

export function guardrailsHash(tab: GuardrailsTab): string {
  return tab === "general" ? "#/guardrails" : `#/guardrails?tab=${tab}`
}

/** The two ways to add funds on the Funding page. Default is a deposit from the owner's wallet. */
export type FundingMethod = "deposit" | "private"

/** Which way to add funds the hash asks for (`#/funding?via=private`). Anything else is deposit. */
export function parseFundingMethod(hash: string): FundingMethod {
  const i = hash.indexOf("?")
  const via = new URLSearchParams(i >= 0 ? hash.slice(i + 1) : "").get("via")
  return via === "private" ? "private" : "deposit"
}

export function fundingHash(method: FundingMethod): string {
  return method === "private" ? "#/funding?via=private" : "#/funding"
}

/** The link to a page, for an <a href>: links open in a new tab with a middle or Ctrl/Cmd click. */
export function hrefOf(page: Page): string {
  return `#/${page}`
}

export function navigate(page: Page): void {
  if (location.hash !== hrefOf(page)) location.hash = hrefOf(page)
}

/** Rewrites an old link (#/agent) to the page it now opens, without a new history entry. */
export function canonicalHash(hash: string): string | undefined {
  const path = hash.replace(/^#\/?/, "").split(/[?#]/, 1)[0]
  return hash.startsWith("#/") && path === "agent" ? "#/agents" : undefined
}

export function usePage(): Page {
  const [page, setPage] = React.useState<Page>(() => parsePage(location.hash))
  React.useEffect(() => {
    const fix = () => {
      const to = canonicalHash(location.hash)
      if (to) history.replaceState(null, "", to)
    }
    fix()
    const on = () => {
      fix()
      const next = parsePage(location.hash)
      setPage((prev) => {
        if (prev !== next) queueMicrotask(() => window.scrollTo({ top: 0 }))
        return next
      })
    }
    window.addEventListener("hashchange", on)
    return () => window.removeEventListener("hashchange", on)
  }, [])
  return page
}
