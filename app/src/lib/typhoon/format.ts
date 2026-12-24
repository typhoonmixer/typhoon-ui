import { num } from "starknet"

export const hex = (x: bigint): string => num.toHex(x)

/** 0x1234abcd…89ef01 — same truncation the original app used. */
export const short = (x: bigint): string => {
  const h = hex(x)
  return h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h
}

/** fri → STRK with up to 4 decimals (display only; 1 STRK = 1e18 fri). */
// Amounts read like the rest of the app (English, dot decimals, grouped thousands: "1,250.5").
const AMOUNT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 })

/** A token amount for display, from a decimal string ("1250.5") or number. Never for inputs. */
export function formatAmount(value: string | number): string {
  const n = typeof value === "number" ? value : Number(value)
  return Number.isFinite(n) ? AMOUNT.format(n) : String(value)
}

export const formatStrk = (fri: bigint): string => formatAmount(Number(fri / 10n ** 14n) / 10_000)

/**
 * The setup file's name: "typhoon-setup-<agent name>.env". The skill's `connect` command looks for
 * exactly this pattern in the agent's Downloads, so the human only has to download it. On BNB Chain
 * the setup is JSON, "typhoon-setup-<agent name>.secret.json", which the EVM skill moves into its
 * private setup path (EVM-next/typhoon-agentic-wallet-evm/SKILL.md step 3).
 */
export function setupFileName(agentName: string, bnb = false): string {
  const slug = agentName
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 40)
  return `typhoon-setup-${slug || "agent"}${bnb ? ".secret.json" : ".env"}`
}

export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }))
  const a = Object.assign(document.createElement("a"), { href: url, download: name })
  a.click()
  URL.revokeObjectURL(url)
}

/** Parse a user-entered felt for display only; undefined if it isn't a number. */
export function tryFelt(s: string): bigint | undefined {
  try {
    return s ? BigInt(s) : undefined
  } catch {
    return undefined
  }
}
