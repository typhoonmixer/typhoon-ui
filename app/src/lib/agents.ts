// Plain-word summaries of the owner's vaults for the "My agents" page.
import type { VaultEntry } from "./typhoon/store"

type AgentState = Pick<VaultEntry, "hasAgent" | "paused" | "guardrailsVersion">

/** The agent's state in one plain word, from what its vault reports. */
export function agentStatus(v: AgentState): {
  word: "Active" | "Paused" | "No access key"
  variant: "success" | "warning"
} {
  if (!v.hasAgent) return { word: "No access key", variant: "warning" }
  if (v.paused) return { word: "Paused", variant: "warning" }
  return { word: "Active", variant: "success" }
}

/** "3 agents · 2 active · 1 without guardrails": what to look at before reading the cards. */
export function agentsSummary(vaults: AgentState[]): string {
  const n = vaults.length
  const parts = [`${n} ${n === 1 ? "agent" : "agents"}`]
  const count = (f: (v: AgentState) => boolean) => vaults.filter(f).length
  const active = count((v) => v.hasAgent && !v.paused)
  const paused = count((v) => v.hasAgent && v.paused)
  const noAgent = count((v) => !v.hasAgent)
  const noGuardrails = count((v) => v.guardrailsVersion === 0n)
  if (active) parts.push(`${active} active`)
  if (paused) parts.push(`${paused} paused`)
  if (noAgent) parts.push(`${noAgent} without an agent`)
  if (noGuardrails) parts.push(`${noGuardrails} without guardrails`)
  return parts.join(" · ")
}

/** "2 of 3 active. 1 paused, 1 without guardrails.": the fleet in one plain sentence. */
export function fleetLine(vaults: AgentState[]): string {
  const count = (f: (v: AgentState) => boolean) => vaults.filter(f).length
  const active = count((v) => v.hasAgent && !v.paused)
  const rest = [
    [count((v) => v.hasAgent && v.paused), "paused"],
    [count((v) => !v.hasAgent), "without an access key"],
    [count((v) => v.guardrailsVersion === 0n), "without guardrails"],
  ]
    .filter(([n]) => n)
    .map(([n, what]) => `${n} ${what}`)
  const head =
    vaults.length === 1 ? (active ? "Active." : "Not active.") : `${active} of ${vaults.length} active.`
  if (!rest.length) return head
  const tail = rest.join(", ")
  return `${head} ${tail[0].toUpperCase()}${tail.slice(1)}.`
}
