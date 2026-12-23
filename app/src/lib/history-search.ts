import type { AgentTx } from "./typhoon/history.ts"

/** Search only the records already opened for this agent, never an RPC or external index. */
export function matchesHistory(
  tx: AgentTx,
  query: string,
  token: (address: bigint) => string,
  protocol: (adapter: bigint) => string | undefined
): boolean {
  const term = query.trim().toLowerCase()
  if (!term) return true
  const title = tx.kind === "private" ? "Private payment" : tx.kind === "wallet" ? "Withdrawal" : "DeFi app"
  const fields = [
    title,
    tx.hash,
    tx.to === undefined ? undefined : "0x" + tx.to.toString(16),
    tx.adapter === undefined ? undefined : protocol(tx.adapter),
    ...tx.out.map((o) => token(o.token)),
    ...tx.back.map(token),
  ]
  return fields.some((field) => field?.toLowerCase().includes(term))
}
