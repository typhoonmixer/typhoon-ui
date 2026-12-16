import {
  ArrowUpRightIcon,
  RefreshCwIcon,
  BotIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleXIcon,
  CoinsIcon,
  CopyIcon,
  EyeOffIcon,
  InfoIcon,
  KeyRoundIcon,
  OctagonPauseIcon,
  PauseIcon,
  PlayIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  VaultIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { PageSkeleton, UnsupportedNetwork } from "@/components/typhoon/gate"
import { PageHeader } from "@/components/typhoon/layout"
import { RefreshButton } from "@/components/typhoon/refresh-button"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { StatusDial } from "@/components/typhoon/storm"
import { useSwitchAgent } from "@/components/typhoon/agent-switch"
import { agentStatus, fleetLine } from "@/lib/agents"
import { hrefOf } from "@/lib/router"
import { formatAmount, hex, short } from "@/lib/typhoon/format"
import { formatUnits } from "@/lib/units"
import { useTyphoon, type ActivityEntry } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

/* ----------------------------------------------------------------------------------------------
 * Setup checklist: numbered rows, the current one carries the action.
 * -------------------------------------------------------------------------------------------- */

interface Step {
  title: string
  done: boolean
  action?: {
    label: string
    icon: LucideIcon
    busy?: boolean
  } & ({ onClick: () => void; href?: never } | { href: string; onClick?: never })
}

function useSteps(): Step[] {
  const t = useTyphoon()
  const s = t.session
  const name = s.vault !== undefined ? t.vaultLabel : "your agent"
  // The agent turns on its private payments itself the first time it runs; until then the
  // checklist says so (status only, nothing for the owner to do).
  const c = t.creation
  const settingUp = c?.state === "running"
  const unfinished = s.vault !== undefined && s.poolPublicKey === 0n && !(settingUp && c?.vault === s.vault)
  return [
    {
      title: "Connect your wallet",
      done: t.connected,
      action: {
        label: "Connect",
        onClick: () => void t.connectWallet(),
        icon: WalletIcon,
        busy: t.busy.connect,
      },
    },
    unfinished
      ? {
          title: `${name} turns on private payments by itself the first time it runs`,
          done: false,
          action: {
            label: "Check again",
            onClick: () => void t.refresh(),
            icon: RefreshCwIcon,
          },
        }
      : {
          title: settingUp ? `Setting up ${c.agent}…` : "Add your first agent",
          done: s.vault !== undefined && !settingUp,
          action: {
            label: settingUp ? "See progress" : "Add an agent",
            href: hrefOf("vault"),
            icon: VaultIcon,
          },
        },
    {
      title: `Set ${name}’s guardrails`,
      done: Boolean(s.version),
      action: {
        label: "Set guardrails",
        href: hrefOf("guardrails"),
        icon: ShieldCheckIcon,
      },
    },
    {
      title: `Add money for ${name} to spend`,
      done: false,
      action: {
        label: "Add funds",
        href: hrefOf("funding"),
        icon: CoinsIcon,
      },
    },
  ]
}

function Checklist({ steps, title = "Get started" }: { steps: Step[]; title?: string }) {
  const current = steps.findIndex((s) => !s.done)
  const doneCount = steps.filter((s) => s.done).length
  return (
    <section className="surface flex flex-col overflow-hidden" aria-labelledby="checklist-title">
      <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
        <h2 id="checklist-title" className="heading text-[1.0625rem] leading-6">
          {title}
        </h2>
        <span className="num shrink-0 text-xs font-medium whitespace-nowrap text-muted-foreground">
          {doneCount} of {steps.length} done
        </span>
      </div>
      <div className="flex gap-1 px-5" aria-hidden>
        {steps.map((s, i) => (
          <span
            key={s.title}
            className={cn(
              "h-1 flex-1 rounded-full",
              s.done ? "bg-success" : i === current ? "bg-foreground/40" : "bg-muted"
            )}
          />
        ))}
      </div>
      <ol className="flex flex-col px-5 pt-2 pb-2">
        {steps.map((s, i) => {
          const isCurrent = i === current
          return (
            <li
              key={s.title}
              aria-current={isCurrent ? "step" : undefined}
              className="flex min-h-12 items-center gap-3 border-b py-2.5 last:border-b-0"
            >
              <span
                className={cn(
                  "num flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  s.done
                    ? "bg-success/15 text-success"
                    : isCurrent
                      ? "bg-foreground text-background"
                      : "text-faint ring-1 ring-border ring-inset"
                )}
              >
                {s.done ? <CheckIcon className="size-3.5" aria-label="Done" /> : i + 1}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 text-sm",
                  s.done && "text-muted-foreground line-through decoration-faint/60",
                  isCurrent && "font-medium",
                  !s.done && !isCurrent && "text-muted-foreground"
                )}
              >
                {s.title}
              </span>
              {isCurrent &&
                s.action &&
                (s.action.href ? (
                  <Button size="sm" asChild>
                    <a href={s.action.href}>{s.action.label}</a>
                  </Button>
                ) : (
                  <Button size="sm" onClick={s.action.onClick} disabled={s.action.busy}>
                    {s.action.busy && <Spinner data-icon="inline-start" />}
                    {s.action.busy ? `${s.action.label}…` : s.action.label}
                  </Button>
                ))}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

/* ----------------------------------------------------------------------------------------------
 * Disconnected: what Typhoon does, shown rather than told, and how to start.
 * -------------------------------------------------------------------------------------------- */

const EXAMPLE_FEED: { what: string; amount: string; ok: boolean; why?: string }[] = [
  { what: "Language model API", amount: "$12.40", ok: true },
  { what: "Weather data", amount: "$3.10", ok: true },
  { what: "Unknown wallet", amount: "$480.00", ok: false, why: "not on its list of wallets" },
  { what: "Flight search", amount: "$25.00", ok: true },
]

/** An illustration of guardrails at work: four payment attempts, one refused. Not live data. */
function ExampleFeed() {
  return (
    <figure
      className="surface shadow-float relative w-full overflow-hidden"
      aria-label="Example: an agent’s payments checked against its guardrails"
    >
      <div className="flex items-center justify-between gap-3 border-b px-5 py-4">
        <span className="flex min-w-0 items-center gap-3">
          <AgentAvatar index={0} label="Research agent" size="md" />
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate text-sm font-semibold">Research agent</span>
            <span className="text-xs text-muted-foreground">Payments today</span>
          </span>
        </span>
        <span className="rounded-full border px-2 py-0.5 text-[0.6875rem] font-medium text-muted-foreground">Example</span>
      </div>
      <ul className="flex flex-col py-1">
        {EXAMPLE_FEED.map((p) => (
          <li
            key={p.what}
            className={cn(
              "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-5 py-2.5",
              !p.ok && "bg-destructive/[0.06]"
            )}
          >
            {p.ok ? (
              <CircleCheckIcon className="size-[1.125rem] text-success" aria-label="Paid" />
            ) : (
              <CircleXIcon className="size-[1.125rem] text-destructive" aria-label="Refused" />
            )}
            <span className="flex min-w-0 flex-col leading-tight">
              <span className="truncate text-sm font-medium">{p.what}</span>
              <span className={cn("text-xs", p.ok ? "text-muted-foreground" : "text-destructive")}>
                {p.ok ? "Paid" : `Refused: ${p.why}`}
              </span>
            </span>
            <span
              className={cn(
                "num text-sm font-medium",
                !p.ok && "text-muted-foreground line-through decoration-destructive/60"
              )}
            >
              {p.amount}
            </span>
          </li>
        ))}
      </ul>
      <figcaption className="flex flex-col gap-2 border-t px-5 py-4">
        <span className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
          <span>Daily limit</span>
          <span className="num">
            <span className="font-medium text-foreground">$40.50</span> of $250
          </span>
        </span>
        <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
          <span className="block h-full w-[16.2%] rounded-full bg-success" />
        </span>
      </figcaption>
    </figure>
  )
}

const HOW_IT_WORKS: [string, string][] = [
  ["Add an agent", "Each agent gets its own account. Only your wallet controls it."],
  ["Set its guardrails", "How much it can spend, how often, and who it can pay. Change them any time."],
  ["Connect your agent", "Tell it “install the skill typhoon-agentic-wallet from skills.sh”. It takes care of the rest."],
]

const WHO_SEES: { who: string; rules: [boolean, string]; money: [boolean, string] }[] = [
  { who: "You", rules: [true, "Read and change"], money: [true, "See and add to"] },
  { who: "Your agent", rules: [true, "Read, so it knows its limits"], money: [true, "Spend, within its guardrails"] },
  { who: "Everyone else", rules: [false, "Scrambled"], money: [false, "Scrambled"] },
]

function Access({ value: [ok, text] }: { value: [boolean, string] }) {
  return (
    <span className={cn("flex items-start gap-2 text-sm", ok ? "text-foreground" : "text-muted-foreground")}>
      {ok ? (
        <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Yes" />
      ) : (
        <EyeOffIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-label="No" />
      )}
      {text}
    </span>
  )
}

function Intro() {
  const t = useTyphoon()
  return (
    <div className="flex flex-col gap-16 pb-6 lg:gap-20">
      <section className="relative grid items-center gap-10 pt-2 @4xl/main:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] @4xl/main:gap-14 lg:pt-8">
        <div className="bg-grid pointer-events-none absolute -inset-x-8 -inset-y-10 opacity-70" aria-hidden />
        <div className="relative flex flex-col gap-6">
          <h1 className="display max-w-[15ch] text-[2.5rem] leading-[1.05] sm:text-[3.25rem]">
            Let your AI agent pay, only within the limits you set.
          </h1>
          <p className="max-w-[46ch] text-[1.0625rem] leading-relaxed text-muted-foreground">
            Give your agent its own account with guardrails you control. It can pay for what it needs, and nothing more.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <Button size="lg" onClick={() => void t.connectWallet()} disabled={t.busy.connect}>
              {t.busy.connect ? <Spinner data-icon="inline-start" /> : <WalletIcon data-icon="inline-start" />}
              Connect wallet to start
            </Button>
            <Button size="lg" variant="ghost" asChild>
              <a href={hrefOf("developer")}>
                How to connect your agent
              </a>
            </Button>
          </div>
          <StatusAlert status={t.status.connect} />
        </div>
        <div className="relative">
          <ExampleFeed />
        </div>
      </section>

      <section aria-labelledby="how-title" className="flex flex-col gap-6">
        <h2 id="how-title" className="heading text-xl leading-7">
          How it works
        </h2>
        <ol className="grid gap-px overflow-hidden rounded-xl bg-border shadow-[0_0_0_1px_var(--border)] sm:grid-cols-3">
          {HOW_IT_WORKS.map(([title, body], i) => (
            <li key={title} className="flex flex-col gap-2 bg-card p-6">
              <span className="num text-[0.8125rem] font-medium text-faint">Step {i + 1}</span>
              <h3 className="heading text-base leading-6">{title}</h3>
              <p className="text-sm leading-relaxed text-muted-foreground">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="who-title" className="grid gap-6 @4xl/main:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] @4xl/main:gap-14">
        <div className="flex flex-col gap-2">
          <h2 id="who-title" className="heading text-xl leading-7">
            Who can see what
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Your agent’s rules and money stay private. Only your wallet can change them.
          </p>
        </div>
        <ul className="surface flex flex-col sm:hidden">
          {WHO_SEES.map((r) => (
            <li key={r.who} className="flex flex-col gap-2 border-b px-5 py-4 last:border-b-0">
              <span className="text-sm font-medium">{r.who}</span>
              <span className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                <span className="pt-0.5">Guardrails</span>
                <Access value={r.rules} />
                <span className="pt-0.5">Balances</span>
                <Access value={r.money} />
              </span>
            </li>
          ))}
        </ul>
        <div className="surface hidden overflow-hidden sm:block">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b text-xs text-muted-foreground">
                <th scope="col" className="w-[30%] px-5 py-3 font-medium">
                  <span className="sr-only">Who</span>
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Guardrails
                </th>
                <th scope="col" className="px-5 py-3 font-medium">
                  Balances
                </th>
              </tr>
            </thead>
            <tbody>
              {WHO_SEES.map((r) => (
                <tr key={r.who} className="border-b last:border-b-0">
                  <th scope="row" className="px-5 py-4 align-top text-sm font-medium">
                    {r.who}
                  </th>
                  <td className="px-5 py-4 align-top">
                    <Access value={r.rules} />
                  </td>
                  <td className="px-5 py-4 align-top">
                    <Access value={r.money} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

/* ----------------------------------------------------------------------------------------------
 * Connected home: the selected agent's state, then every agent, then what happened.
 * -------------------------------------------------------------------------------------------- */

function ago(d: Date): string {
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000))
  if (s < 60) return "Just now"
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return d.toLocaleDateString()
}

/** A link to the transaction on a public block explorer (Voyager). */
function txUrl(chainId: string, hash: string): string {
  const base = chainId === "SN_MAIN" ? "https://voyager.online" : "https://sepolia.voyager.online"
  return `${base}/tx/${hash}`
}

function SectionHead({ id, title, note, action }: { id: string; title: string; note?: string; action?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-4">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id={id} className="heading text-[1.0625rem] leading-6">
          {title}
        </h2>
        {note && <p className="text-[0.8125rem] text-muted-foreground">{note}</p>}
      </div>
      {action}
    </div>
  )
}

function Activity({ entries }: { entries: ActivityEntry[] }) {
  const t = useTyphoon()
  return (
    <section className="surface flex min-w-0 flex-col overflow-hidden" aria-labelledby="activity-title">
      <SectionHead id="activity-title" title="Recent activity" note="What you did in this browser tab" />
      {entries.length === 0 ? (
        <div className="mx-5 mb-5 flex min-h-36 flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed px-6 py-8 text-center">
          <p className="text-sm font-medium">Nothing yet</p>
          <p className="max-w-[34ch] text-[0.8125rem] text-muted-foreground">
            Changes you approve in your wallet, like adding funds or saving guardrails, show up here.
          </p>
        </div>
      ) : (
        <ol className="flex flex-col border-t">
          {entries.slice(0, 8).map((e) => {
            const Icon = e.kind === "ok" ? CircleCheckIcon : e.kind === "err" ? CircleXIcon : InfoIcon
            return (
              <li key={e.id} className="flex items-start gap-3 border-b px-5 py-3 last:border-b-0">
                <Icon
                  className={cn(
                    "mt-0.5 size-4 shrink-0",
                    e.kind === "ok" ? "text-success" : e.kind === "err" ? "text-destructive" : "text-faint"
                  )}
                  aria-label={e.kind === "ok" ? "Done" : e.kind === "err" ? "Failed" : "Note"}
                />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{e.label}</span>
                  {e.agent && <span className="truncate text-xs text-muted-foreground">{e.agent}</span>}
                  {e.detail && e.kind !== "ok" && (
                    <span className="line-clamp-2 text-xs text-muted-foreground" title={e.detail}>
                      {e.detail}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 flex-col items-end">
                  <time
                    className="num text-xs whitespace-nowrap text-muted-foreground"
                    dateTime={e.at.toISOString()}
                    title={e.at.toLocaleString()}
                  >
                    {ago(e.at)}
                  </time>
                  {e.hash && (
                    <a
                      href={txUrl(t.settings.chainId, e.hash)}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      Receipt
                      <ArrowUpRightIcon className="size-3" aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

/** Every agent at a glance: state, guardrails, and a way to show each one. */
function AllAgents() {
  const t = useTyphoon()
  const switchTo = useSwitchAgent()
  const vaults = t.session.vaults
  if (!vaults?.length) return null
  const cols =
    "grid-cols-[minmax(0,1fr)_auto] @lg:grid-cols-[minmax(0,1.5fr)_minmax(7rem,0.8fr)_minmax(5.5rem,0.8fr)_6.5rem]"
  return (
    <section className="surface @container flex flex-col overflow-hidden" data-testid="all-agents" aria-labelledby="agents-title">
      <SectionHead
        id="agents-title"
        title="Your agents"
        note={fleetLine(vaults)}
        action={
          <Button variant="outline" size="sm" asChild>
            <a href={hrefOf("agents")}>
              Manage
            </a>
          </Button>
        }
      />
      <div
        className={cn("hidden gap-4 border-y bg-muted/40 px-5 py-2 text-xs font-medium text-muted-foreground @lg:grid", cols)}
        aria-hidden
      >
        <span>Agent</span>
        <span>Status</span>
        <span>Guardrails</span>
        <span />
      </div>
      <ul className="flex flex-col border-t @lg:border-t-0">
        {vaults.map((v) => {
          const selected = v.index === t.session.vaultIndex
          const st = agentStatus(v)
          return (
            <li
              key={v.index}
              // The whole row picks the agent (the Select button is its keyboard way in).
              onClick={selected ? undefined : () => void switchTo(v.index)}
              className={cn(
                "relative grid min-h-14 items-center gap-x-4 gap-y-1 border-b px-5 py-2.5 last:border-b-0",
                cols,
                selected ? "bg-muted/40" : "cursor-pointer transition-colors hover:bg-muted/30"
              )}
            >
              {selected && <span className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-signal" aria-hidden />}
              <span className="flex min-w-0 items-center gap-3">
                <AgentAvatar index={v.index} label={v.label} />
                <span className="flex min-w-0 flex-col leading-tight">
                  <span className="truncate text-sm font-medium">{v.label}</span>
                  <span className="text-xs text-muted-foreground @lg:hidden">
                    {st.word}
                    {v.guardrailsVersion === 0n && ", no guardrails"}
                  </span>
                </span>
              </span>
              <span className="hidden @lg:block">
                <Badge variant={st.variant}>{st.word}</Badge>
              </span>
              <span className="hidden text-sm @lg:block">
                {v.guardrailsVersion > 0n ? (
                  <span className="flex items-center gap-1.5">
                    <ShieldCheckIcon className="size-4 text-success" aria-hidden />
                    Set
                  </span>
                ) : (
                  <span className="flex items-center gap-1.5 text-warning">
                    <ShieldAlertIcon className="size-4" aria-hidden />
                    Not set
                  </span>
                )}
              </span>
              <span className="flex justify-end">
                {selected ? (
                  <span className="inline-flex h-8 items-center gap-1 px-1 text-xs font-medium text-muted-foreground">
                    <CheckIcon className="size-3.5 text-signal" aria-hidden />
                    Selected
                  </span>
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation()
                      void switchTo(v.index)
                    }}
                    aria-label={`Select ${v.label}`}
                  >
                    Select
                  </Button>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

type Tone = "success" | "warning" | "danger" | "muted"

const DOT: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-destructive",
  muted: "bg-faint",
}

/** One fact about the selected agent: a label, its value with a status dot, and a hint. */
function Fact({
  label,
  value,
  hint,
  tone = "muted",
}: {
  label: string
  value: React.ReactNode
  hint: React.ReactNode
  tone?: Tone
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 bg-card px-4 py-4 sm:px-6">
      <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "flex items-center gap-2 text-[0.9375rem] font-semibold",
          tone === "warning" && "text-warning",
          tone === "danger" && "text-destructive"
        )}
      >
        <span className={cn("size-2 shrink-0 rounded-full", DOT[tone])} aria-hidden />
        <span className="num truncate">{value}</span>
      </dd>
      <dd className="text-xs leading-relaxed text-muted-foreground">{hint}</dd>
    </div>
  )
}

/** The selected agent, at a glance: its state as a dial, what to do next, and four facts. */
function AgentStatusPanel() {
  const t = useTyphoon()
  const s = t.session
  const info = s.info!
  const name = t.vaultLabel
  const paused = info.paused
  const noAgent = info.agentPublicKey === 0n
  const guarded = Boolean(s.version)
  const privateOn = s.poolPublicKey !== undefined && s.poolPublicKey !== 0n
  // The agent's private balance, every token the same way, most held first (once its keys are open).
  const balance = s.balancesFailed
    ? "Couldn’t read"
    : s.balances === undefined
      ? undefined
      : s.balances.length > 0
        ? s.balances
            .map((b) => `${formatAmount(formatUnits(b.amount, b.decimals))}\u00a0${t.tokenName(`0x${b.token.toString(16)}`)}`)
            .join(" · ")
        : "0"
  // Typhoon itself has stopped every agent's payments (the banner above says so): never "Allowed".
  const halted = Boolean(s.registryState?.agentsPaused)

  type State = { tone: Tone; icon: LucideIcon; title: string; lede: string; live?: boolean }
  const state = ((): State => {
    if (!guarded)
      return {
        tone: "warning",
        icon: ShieldAlertIcon,
        title: "Can’t pay yet",
        lede: "Set its guardrails: how much it can spend and who it can pay. Until then, every payment is refused.",
      }
    if (halted)
      return {
        tone: "warning",
        icon: OctagonPauseIcon,
        title: "Paused by Typhoon",
        lede: "Typhoon has paused every agent’s payments for now. Its guardrails and money stay as they are.",
      }
    if (paused)
      return {
        tone: "warning",
        icon: PauseIcon,
        title: "Paused",
        lede: "It can’t make any payment until you resume it. Its guardrails and money stay as they are.",
      }
    if (noAgent)
      return {
        tone: "warning",
        icon: KeyRoundIcon,
        title: "No access key",
        lede: "Its key was removed. Create a new one to let it pay again.",
      }
    return {
      tone: "success",
      icon: ShieldCheckIcon,
      title: "Active and protected",
      lede: "Every payment it makes is checked against your guardrails before it goes through.",
      live: true,
    }
  })()
  // The Payments fact, worded like the panel's state.
  const [payValue, payHint] = !guarded
    ? ["Refused", "Until guardrails are set"]
    : halted
      ? ["Paused by Typhoon", "Until Typhoon lifts it"]
      : paused
        ? ["Paused", "Resume to allow them"]
        : noAgent
          ? ["No access key", "Create one on Agents"]
          : ["Allowed", "Each one checked first"]

  const copyAddress = () =>
    void navigator.clipboard.writeText(hex(s.vault!)).then(
      () => toast.success(`${name}’s address copied`),
      () => toast.error("Could not copy the address")
    )

  const Icon = state.icon
  const busy = t.busy.controls

  return (
    <section className="surface @container overflow-hidden" aria-labelledby="agent-state-title">
      <div className="grid gap-6 p-5 @lg:grid-cols-[auto_minmax(0,1fr)] @lg:items-center @lg:gap-x-7 @lg:gap-y-5 @lg:p-7 @4xl:grid-cols-[auto_minmax(0,1fr)_15.5rem]">
        <StatusDial
          tone={state.tone}
          live={state.live}
          className="size-24 @lg:row-span-2 @lg:size-28 @4xl:row-span-1"
        >
          <Icon className="size-6" aria-hidden />
        </StatusDial>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
            <AgentAvatar index={s.vaultIndex ?? 0} label={name} size="xs" />
            <span className="truncate font-medium text-foreground">{name}</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={copyAddress}
                  className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 font-mono text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  translate="no"
                >
                  <span className="sr-only">Copy address</span>
                  {short(s.vault!)}
                  <CopyIcon className="size-3" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent>Copy address</TooltipContent>
            </Tooltip>
          </div>
          <h2 id="agent-state-title" className="display text-[1.75rem] leading-9 sm:text-[2rem] sm:leading-10">
            {state.title}
          </h2>
          <p className="max-w-[54ch] text-[0.9375rem] leading-relaxed text-muted-foreground">{state.lede}</p>
        </div>
        <div className="flex flex-col gap-2 @lg:flex-row @lg:flex-wrap @4xl:col-start-3 @4xl:row-start-1 @4xl:flex-col">
          {!guarded ? (
            <Button asChild>
              <a href={hrefOf("guardrails")}>
                <ShieldCheckIcon data-icon="inline-start" />
                Set guardrails
              </a>
            </Button>
          ) : paused ? (
            <Button onClick={() => void t.agentControl("unpause")} disabled={busy}>
              {busy ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
              Resume payments
            </Button>
          ) : noAgent ? (
            <Button asChild>
              <a href={hrefOf("agents")}>
                <KeyRoundIcon data-icon="inline-start" />
                Create access key
              </a>
            </Button>
          ) : (
            <Button variant="outline" onClick={() => void t.agentControl("pause")} disabled={busy}>
              {busy ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
              Pause payments
            </Button>
          )}
          <div className="flex gap-2">
            {guarded && (
              <Button variant="outline" className="flex-1 @lg:flex-none @4xl:flex-1" asChild>
                <a href={hrefOf("guardrails")}>
                  Guardrails
                </a>
              </Button>
            )}
            <Button variant="outline" className="flex-1 @lg:flex-none @4xl:flex-1" asChild>
              <a href={hrefOf("funding")}>
                Add funds
              </a>
            </Button>
          </div>
        </div>
      </div>
      <dl className="grid grid-cols-1 gap-px border-t bg-border @lg:grid-cols-3">
        <Fact
          label="Guardrails"
          tone={guarded ? "success" : "warning"}
          value={guarded ? "Set" : "Not set"}
          hint={
            guarded
              ? `Saved ${s.version!.toString()} ${s.version === 1n ? "time" : "times"}`
              : "Payments are refused until set"
          }
        />
        <Fact
          label="Payments"
          tone={state.tone === "success" ? "success" : "warning"}
          value={payValue}
          hint={payHint}
        />
        <Fact
          label="Balance"
          tone={!privateOn ? "warning" : balance === undefined ? "muted" : "success"}
          value={!privateOn ? "Not on yet" : balance ?? (s.viewingKey === undefined ? "Hidden" : "Reading…")}
          hint={
            !privateOn ? (
              `On after ${name}’s first run`
            ) : s.viewingKey === undefined ? (
              <button
                type="button"
                onClick={() => void t.loadAgent()}
                disabled={t.busy.details}
                className="rounded-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
              >
                {t.busy.details ? "Waiting for your wallet…" : "Show details"}
              </button>
            ) : s.balances && s.balances.length > 1 ? (
              `and ${s.balances.length - 1} more ${s.balances.length === 2 ? "token" : "tokens"}, hidden from others`
            ) : (
              "Hidden from others"
            )
          }
        />
      </dl>
    </section>
  )
}

function Home() {
  const t = useTyphoon()
  const s = t.session
  const steps = useSteps()
  const ready = s.vault !== undefined && s.info !== undefined
  const name = t.vaultLabel
  const unfinished = steps.some((x) => !x.done && !x.title.startsWith("Add money"))
  const [refreshing, setRefreshing] = React.useState(false)
  const refresh = () => {
    setRefreshing(true)
    void t.refresh().finally(() => setRefreshing(false))
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        className="pb-1 lg:pb-3"
        title="Overview"
        actions={<RefreshButton busy={refreshing} onClick={refresh} />}
      />

      {ready ? (
        <>
          <AgentStatusPanel />
          <StatusAlert status={t.status.controls} />
        </>
      ) : (
        <section
          className="surface @container flex flex-col gap-5 p-6 sm:p-7"
          aria-labelledby="first-agent-title"
        >
          <div className="flex flex-col gap-5 @lg:flex-row @lg:items-center @lg:gap-7">
            <StatusDial tone="muted" className="size-24">
              <BotIcon className="size-6 text-muted-foreground" aria-hidden />
            </StatusDial>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <h2 id="first-agent-title" className="display text-[1.75rem] leading-9">
                Add your first agent
              </h2>
              <p className="max-w-[54ch] text-[0.9375rem] leading-relaxed text-muted-foreground">
                Each agent gets its own account that only your wallet controls. Add as many as you like.
              </p>
            </div>
            <Button asChild>
              <a href={hrefOf("vault")}>Add an agent</a>
            </Button>
          </div>
        </section>
      )}

      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <AllAgents />
          {!ready ? (
            <Checklist steps={steps} />
          ) : (
            unfinished && <Checklist steps={steps} title={`Waiting for ${name}`} />
          )}
        </div>
        <Activity entries={t.activity} />
      </div>
    </div>
  )
}

export function OverviewPage() {
  const t = useTyphoon()
  if (!t.connected)
    return t.restoring ? <PageSkeleton layout="overview" label="Reconnecting your wallet" /> : <Intro />
  if (t.unsupportedNetwork)
    return (
      <div className="flex flex-col">
        <PageHeader title="Overview" />
        <UnsupportedNetwork />
      </div>
    )
  const s = t.session
  // Switching agents: the next one is still loading, it isn't "no agent".
  if (t.loading || (s.vaults?.length && (s.vault === undefined || !s.info)))
    return (
      <div className="flex flex-col gap-6">
        <PageHeader className="pb-1 lg:pb-3" title="Overview" />
        <PageSkeleton layout="overview" label="Loading your agents" />
      </div>
    )
  return <Home />
}
