import {
  ChevronDownIcon,
  CircleAlertIcon,
  InfoIcon,
  LockKeyholeIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UserXIcon,
} from "lucide-react"
import * as React from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Spinner } from "@/components/ui/spinner"
import { Ledger, SettingCard } from "@/components/typhoon/layout"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { hrefOf } from "@/lib/router"
import { formatAmount } from "@/lib/typhoon/format"
import { BLOCKS_PER_DAY, BLOCKS_PER_HOUR, windowUnit } from "@/lib/typhoon/guardrails"
import { formatUnits } from "@/lib/units"
import { type AgentAction, useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

function Confirm({
  trigger,
  title,
  description,
  confirm,
  destructive,
  icon: Icon,
  onConfirm,
}: {
  trigger: React.ReactNode
  title: string
  description: React.ReactNode
  confirm: string
  destructive?: boolean
  icon: typeof UserXIcon
  onConfirm: () => void
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogMedia className={destructive ? "bg-destructive/10 text-destructive" : undefined}>
            <Icon />
          </AlertDialogMedia>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2">{description}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={destructive ? "destructive" : "default"} onClick={onConfirm}>
            {confirm}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** A short plain note with an icon (never a monospace footnote). */
function Note({ children, tone = "info" }: { children: React.ReactNode; tone?: "info" | "warning" }) {
  const Icon = tone === "warning" ? TriangleAlertIcon : InfoIcon
  return (
    <p
      className={cn(
        "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-[0.8125rem] leading-relaxed",
        tone === "warning" ? "border-warning/25 bg-warning/[0.06] text-foreground" : "bg-muted/50 text-muted-foreground"
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "warning" ? "text-warning" : "text-faint")} aria-hidden />
      <span>{children}</span>
    </p>
  )
}

/** Technical values (keys, addresses), folded away for people who need them. */
export function TechnicalDetails({ rows, className }: { rows: [string, React.ReactNode][]; className?: string }) {
  const [open, setOpen] = React.useState(false)
  return (
    <Collapsible open={open} onOpenChange={setOpen} className={className}>
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 rounded-md text-[0.8125rem] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ChevronDownIcon className={cn("size-4 transition-transform", open && "rotate-180")} aria-hidden />
          {open ? "Hide technical details" : "Show technical details"}
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <Ledger className="mt-3 rounded-lg border bg-muted/30 px-3.5 [&_dd]:font-normal" rows={rows} />
      </CollapsibleContent>
    </Collapsible>
  )
}

/** What the agent holds privately, per token: its unspent STRK20 notes, read with its viewing key. */
function Balance() {
  const t = useTyphoon()
  const s = t.session
  const name = t.vaultLabel
  const rows = s.balances
  const symbol = (token: bigint) => t.tokenName(`0x${token.toString(16)}`)
  const amount = (b: { amount: bigint; decimals: number }) => formatAmount(formatUnits(b.amount, b.decimals))

  let body: React.ReactNode
  if (s.poolPublicKey === 0n) {
    body = <Note>{name} turns on private payments by itself the first time it runs. Its balance shows here after that.</Note>
  } else if (s.viewingKey === undefined) {
    body = (
      <p className="flex max-w-[60ch] items-start gap-2.5 text-sm leading-relaxed text-muted-foreground">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
        <span>Hidden because the signature was skipped when you connected.</span>
        <Button variant="link" className="h-auto p-0 text-sm" onClick={() => void t.loadAgent()} disabled={t.busy.details}>
          Show details
        </Button>
      </p>
    )
  } else if (s.balancesFailed) {
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <Note tone="warning">We couldn’t read {name}’s balance. Check your connection and try again.</Note>
        <Button variant="outline" size="sm" onClick={() => void t.refresh()}>
          <RefreshCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    )
  } else if (rows === undefined) {
    body = (
      <div role="status" className="flex flex-col gap-2">
        <span className="sr-only">Reading {name}’s balance…</span>
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-3 w-32" />
      </div>
    )
  } else if (rows.length === 0) {
    body = <p className="text-sm leading-relaxed text-muted-foreground">No funds yet. Add some so {name} can pay.</p>
  } else {
    const [first, ...rest] = rows
    body = (
      <div className="flex flex-col gap-3">
        <span className="num heading text-[2rem] leading-10">
          {amount(first)}
          <span className="ml-1.5 text-base font-medium text-muted-foreground">{symbol(first.token)}</span>
        </span>
        {rest.length > 0 && (
          <Ledger
            className="border-t"
            rows={rest.map((b) => [symbol(b.token), <span className="num">{amount(b)}</span>])}
          />
        )}
      </div>
    )
  }

  return (
    <SettingCard
      id="balance"
      title="Balance"
      description={`What ${name} can spend, within its guardrails. Only you and ${name} can see it.`}
    >
      {body}
    </SettingCard>
  )
}

/** "in 5 h 12 min", "in 12 min", "in 3 days": how long a number of blocks takes (about 2 s each). */
function inTime(blocks: bigint): string {
  if (blocks <= 0n) return "now"
  if (blocks >= 2n * BLOCKS_PER_DAY) return `in ${(blocks + BLOCKS_PER_DAY / 2n) / BLOCKS_PER_DAY}\u00a0days`
  const minutes = (blocks * 60n + BLOCKS_PER_HOUR - 1n) / BLOCKS_PER_HOUR
  const h = minutes / 60n
  const m = minutes % 60n
  return h > 0n ? `in ${h}\u00a0h${m ? ` ${m}\u00a0min` : ""}` : `in ${m}\u00a0min`
}

/**
 * The agent's guardrails as they stand now: what it has spent this period and what's left, how
 * many payments it made, when the limits reset and when they end. Read with the viewing key from
 * the connect signature; the Guardrails page changes them.
 */
function GuardrailsUsage() {
  const t = useTyphoon()
  const s = t.session
  const name = t.vaultLabel
  const l = s.limits
  const unit = l ? windowUnit(l.windowBlocks.toString()) : "day"
  const thisPeriod = /^\d/.test(unit) ? "this period" : unit === "day" ? "today" : `this ${unit}`
  const symbol = (token: bigint) => t.tokenName(`0x${token.toString(16)}`)
  const whole = (token: bigint, x: bigint) =>
    formatAmount(formatUnits(x, s.limitDecimals?.[`0x${token.toString(16)}`] ?? 18))
  const dollars = (x: bigint) => `$${formatAmount(formatUnits(x, 6))}`
  const share = (spent: bigint, most: bigint) => (most ? Number((spent * 1000n) / most) / 1000 : 1)

  let body: React.ReactNode
  if (!s.version) {
    body = <Note tone="warning">No guardrails yet, so every payment {name} tries is refused.</Note>
  } else if (s.viewingKey === undefined) {
    body = (
      <p className="flex max-w-[60ch] items-start gap-2.5 text-sm leading-relaxed text-muted-foreground">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
        <span>Hidden because the signature was skipped when you connected.</span>
        <Button variant="link" className="h-auto p-0 text-sm" onClick={() => void t.loadAgent()} disabled={t.busy.details}>
          Show details
        </Button>
      </p>
    )
  } else if (!l) {
    body = (
      <div role="status" className="flex flex-col gap-3">
        <span className="sr-only">Reading {name}’s guardrails…</span>
        <Skeleton className="h-4 w-56" />
        <Skeleton className="h-2 w-full" />
        <Skeleton className="h-2 w-full" />
      </div>
    )
  } else {
    const bars: { label: string; spent: string; most: string; left: string; share: number; sub?: string }[] = [
      ...l.tokens.map((x) => ({
        label: `${symbol(x.token)} spent ${thisPeriod}`,
        spent: whole(x.token, x.spentThisWindow),
        most: whole(x.token, x.maxPerWindow),
        left: whole(x.token, x.leftThisWindow),
        share: share(x.spentThisWindow, x.maxPerWindow),
        sub: `Up to ${whole(x.token, x.maxPerPayment)} per payment`,
      })),
      ...(l.usdc
        ? [
            {
              label: `${l.tokens.length ? "Other tokens" : "Spent"} ${thisPeriod}, in dollars`,
              spent: dollars(l.usdc.spentThisWindow),
              most: dollars(l.usdc.maxPerWindow),
              left: dollars(l.usdc.leftThisWindow),
              share: share(l.usdc.spentThisWindow, l.usdc.maxPerWindow),
              sub: `Up to ${dollars(l.usdc.maxPerPayment)} per payment`,
            },
          ]
        : []),
    ]
    if (l.maxPaymentsPerWindow)
      bars.push({
        label: `Payments ${thisPeriod}`,
        spent: l.paymentsThisWindow.toString(),
        most: l.maxPaymentsPerWindow.toString(),
        left: (l.paymentsLeft ?? 0).toString(),
        share: l.paymentsThisWindow / l.maxPaymentsPerWindow,
      })
    const reset = inTime(l.nextWindowBlock - l.block)
    const blocked =
      l.blockedBy === "TY_AGENT_EXPIRED"
        ? `${name}’s guardrails have ended, so it can’t pay. Set an end date further out.`
        : l.blockedBy === "TY_RATE_LIMIT_EXCEEDED"
          ? `${name} made all its payments for ${thisPeriod}. It can pay again ${reset}.`
          : undefined
    const facts: [string, React.ReactNode][] = [
      ["Limits reset", <span className="num">{reset}</span>],
    ]
    if (!l.maxPaymentsPerWindow)
      facts.push([`Payments ${thisPeriod}`, <span className="num">{l.paymentsThisWindow}, no limit</span>])
    facts.push(
      ["Can pay", l.recipients ? `${l.recipients.length} ${l.recipients.length === 1 ? "wallet" : "wallets"} on your list` : "Any wallet"],
      ["Withdrawals", l.allowWithdraw ? "Allowed" : "Not allowed"],
      ["Apps", l.protocols.length ? `${l.protocols.length} allowed` : "None"],
      [
        "Ends",
        l.expiryBlock === 0n ? "No end date" : l.expiryBlock <= l.block ? "Ended" : inTime(l.expiryBlock - l.block).replace(/^in /, "In "),
      ]
    )
    body = (
      <div className="flex flex-col gap-5">
        {blocked && <Note tone="warning">{blocked}</Note>}
        {bars.length === 0 ? (
          <Note tone="warning">No spending limit is set, so {name} can’t send any token. Add one on the Guardrails page.</Note>
        ) : (
          <ul className="flex flex-col gap-4">
            {bars.map((b) => {
              const full = b.share >= 1
              const near = !full && b.share >= 0.8
              return (
                <li key={b.label} className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                    <span className="text-sm font-medium">{b.label}</span>
                    <span className="num text-sm">
                      <span className="font-semibold">{b.spent}</span>
                      <span className="text-muted-foreground"> of {b.most}</span>
                    </span>
                  </div>
                  <div
                    className="h-2 overflow-hidden rounded-full bg-muted"
                    role="meter"
                    aria-label={b.label}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(Math.min(1, b.share) * 100)}
                  >
                    <div
                      className={cn("h-full rounded-full transition-[width]", full ? "bg-destructive" : near ? "bg-warning" : "bg-success")}
                      style={{ width: `${Math.max(b.share > 0 ? 2 : 0, Math.min(1, b.share) * 100)}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap justify-between gap-x-4 text-xs text-muted-foreground">
                    <span className={cn("num", full && "text-destructive", near && "text-warning")}>{b.left} left</span>
                    {b.sub && <span className="num">{b.sub}</span>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
        <Ledger className="border-t" rows={facts} />
      </div>
    )
  }

  return (
    <SettingCard
      id="guardrails"
      title="Guardrails"
      description={`What ${name} has spent and what it can still spend. Every payment is checked against these first.`}
      action={
        <Button variant={s.version ? "outline" : "default"} asChild>
          <a href={hrefOf("guardrails")}>
            <ShieldCheckIcon data-icon="inline-start" />
            {s.version ? "Change guardrails" : "Set guardrails"}
          </a>
        </Button>
      }
    >
      {body}
    </SettingCard>
  )
}

/**
 * The agent's actions, beside its other buttons: pause or resume its payments, replace (or create)
 * its access key, and remove the key. The key changes ask for confirmation first.
 */
export function AgentActions() {
  const t = useTyphoon()
  const info = t.session.info!
  const paused = info.paused
  const noAgent = info.agentPublicKey === 0n
  const busy = t.busy.controls
  const name = t.vaultLabel
  return (
    <>
      {!noAgent &&
        (paused ? (
          <Button variant="outline" onClick={() => void t.agentControl("unpause")} disabled={busy}>
            {busy ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
            Resume payments
          </Button>
        ) : (
          <Button variant="outline" onClick={() => void t.agentControl("pause")} disabled={busy}>
            {busy ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
            Pause payments
          </Button>
        ))}
      <Confirm
        icon={RotateCwIcon}
        title={noAgent ? `Give ${name} a new access key?` : `Replace ${name}’s access key?`}
        description={
          <>
            <span>Your wallet will ask you to approve one transaction.</span>
            {!noAgent && <span>The current key stops working right away, so the old setup file can no longer pay.</span>}
            <span>You’ll get a new setup file to give to {name}. Its money and rules stay the same.</span>
          </>
        }
        confirm={noAgent ? "Create key" : "Replace key"}
        onConfirm={() => void t.agentControl("rotate-agent")}
        trigger={
          <Button variant={noAgent ? "default" : "outline"} disabled={busy}>
            <RotateCwIcon data-icon="inline-start" />
            {noAgent ? "Create access key" : "Replace access key"}
          </Button>
        }
      />
      {!noAgent && (
        <Confirm
          icon={CircleAlertIcon}
          destructive
          title={`Remove ${name}’s access key?`}
          description={
            <>
              <span>{name} won’t be able to make any payment. Its money and rules stay where they are.</span>
              <span>Your other agents aren’t affected. You can create a new key at any time.</span>
            </>
          }
          confirm="Remove key"
          onConfirm={() => void t.agentControl("remove-agent" satisfies AgentAction)}
          trigger={
            <Button variant="outline" className="text-destructive hover:text-destructive" disabled={busy}>
              <UserXIcon data-icon="inline-start" />
              Remove key
            </Button>
          }
        />
      )}
    </>
  )
}

/** The selected agent's details, shown under its name and buttons on the Agents page. */
export function AgentControls() {
  const t = useTyphoon()
  return (
    <div className="flex flex-col gap-5">
      <StatusAlert status={t.status.controls} />
      <Balance />
      <GuardrailsUsage />
    </div>
  )
}
