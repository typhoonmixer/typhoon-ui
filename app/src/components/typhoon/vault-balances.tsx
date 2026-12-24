import { EyeIcon, EyeOffIcon, RefreshCwIcon } from "lucide-react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useTyphoon } from "@/lib/typhoon/store"
import { formatUnits } from "@/lib/units"
import { cn } from "@/lib/utils"

const HIDDEN = "typhoon.hideVaultBalances"

// Keep the exact token precision. Summing unlike assets would need a separate price source.
function tokenAmount(amount: bigint, decimals: number) {
  const [whole, fraction] = formatUnits(amount, decimals).split(".")
  const grouped = BigInt(whole).toLocaleString("en-US")
  return fraction ? grouped + "." + fraction : grouped
}

/** A display preference for vault balances only. Never mask transaction or approval amounts. */
export function VaultBalances({ banner = false, publicOnly = false }: { banner?: boolean; publicOnly?: boolean }) {
  const t = useTyphoon()
  const s = t.session
  const [hidden, setHidden] = useState(() => {
    try {
      return sessionStorage.getItem(HIDDEN) === "1"
    } catch {
      return false
    }
  })
  const toggle = () => {
    setHidden(!hidden)
    try {
      sessionStorage.setItem(HIDDEN, hidden ? "0" : "1")
    } catch {
      // Storage may be disabled. The toggle still works on the current screen.
    }
  }
  const secondary = banner ? "text-blue-100" : "text-muted-foreground"
  const action = banner ? "bg-white/10 text-white hover:bg-white/20 hover:text-white" : ""
  // The public token balance is available even before registration or when private reads fail.
  const waiting = s.waitingPublic
  const showPublic = waiting !== undefined && (publicOnly || waiting > 0n)
  const visibility = (
    <Button size="icon" variant="ghost" aria-label={hidden ? "Show vault balances" : "Hide vault balances"}
      className={cn("rounded-full", banner && "hover:bg-white/15 hover:text-white")} onClick={toggle}>
      {hidden ? <EyeOffIcon /> : <EyeIcon />}
    </Button>
  )
  const publicBalance = showPublic && (
    <div className="flex min-w-0 flex-col gap-1" data-testid="public-vault-balance">
      <div className="flex items-center gap-2">
        <span className={cn("text-sm font-medium", secondary)}>WBNB outside Veil</span>
        {visibility}
      </div>
      {hidden ? (
        <p className="text-2xl tracking-widest" aria-label="Balances hidden">••••••</p>
      ) : (
        <p className={cn("font-semibold wrap-anywhere tabular-nums", publicOnly ? "text-lg" : "text-2xl sm:text-3xl")}>
          {tokenAmount(waiting, 18)} WBNB
        </p>
      )}
      {waiting > 0n && (
        <p className={cn("text-sm", secondary)}>
          This WBNB is already at the address. Once registered, the agent can deposit it into Veil. Do not resend it.
        </p>
      )}
    </div>
  )
  if (publicOnly) return publicBalance || null
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {publicBalance}
      <PrivateBalances hidden={hidden} visibility={!showPublic && visibility} secondary={secondary} action={action} />
    </div>
  )
}

function PrivateBalances({ hidden, visibility, secondary, action }: {
  hidden: boolean
  visibility: React.ReactNode
  secondary: string
  action: string
}) {
  const t = useTyphoon()
  const s = t.session
  const rows = s.balances
  if (s.viewingKeyError) return <p className={cn("text-sm", secondary)}>{s.viewingKeyError}</p>
  if (s.poolPublicKey === 0n)
    return <p className={cn("text-sm", secondary)}>{s.waitingPublic !== undefined
      ? "Private balance unavailable until registration."
      : "Your agent activates private balances on its first run."}</p>
  if (s.viewingKey === undefined || s.balancesFailed) {
    const locked = s.viewingKey === undefined
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>{locked ? "Sign with your wallet to view private balances." : "Couldn’t read balances."}</span>
        <Button variant="secondary" size="sm" className={action} disabled={t.busy.details}
          onClick={() => void (locked ? t.loadAgent() : t.refresh())}>
          {locked ? <EyeIcon /> : <RefreshCwIcon />}
          {locked ? "Show details" : "Try again"}
        </Button>
      </div>
    )
  }
  if (!rows) return <div role="status"><span className="sr-only">Reading balances…</span><Skeleton className="h-10 w-44 opacity-50" /></div>
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center gap-2">
        <span className={cn("text-sm font-medium", secondary)}>Private balances</span>
        {visibility}
      </div>
      {hidden ? (
        <p className="text-2xl tracking-widest" aria-label="Balances hidden">••••••</p>
      ) : rows.length === 0 ? (
        <p className="text-lg font-semibold">{s.waitingPublic !== undefined ? "No private funds yet" : "No funds yet"}</p>
      ) : (
        <ul data-testid="balance-rows" className="flex flex-wrap gap-x-8 gap-y-3">
          {rows.map((row) => (
            <li key={row.token.toString()} className="min-w-0 text-2xl leading-tight font-semibold wrap-anywhere tabular-nums sm:text-3xl">
              {tokenAmount(row.amount, row.decimals)}{" "}
              <span className={cn("text-base font-medium", secondary)}>{t.tokenName("0x" + row.token.toString(16))}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
