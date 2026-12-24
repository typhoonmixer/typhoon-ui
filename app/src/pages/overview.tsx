import {
  ArrowUpRightIcon,
  ArrowRightIcon,
  HistoryIcon,
  BlocksIcon,
  CreditCardIcon,
  CandlestickChartIcon,
  LockKeyholeIcon,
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

import { GuardrailPreview } from "@/components/typhoon/guardrail-preview"
import { VaultBalances } from "@/components/typhoon/vault-balances"
import { WalletBanner } from "@/components/typhoon/wallet-banner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { LockedEmpty, PageSkeleton, UnsupportedNetwork } from "@/components/typhoon/gate"
import { PageHeader } from "@/components/typhoon/layout"
import { RefreshButton } from "@/components/typhoon/refresh-button"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { StatusDial } from "@/components/typhoon/storm"
import { useSwitchAgent } from "@/components/typhoon/agent-switch"
import { agentStatus, fleetLine } from "@/lib/agents"
import { hrefOf } from "@/lib/router"
import { hex, short } from "@/lib/typhoon/format"
import { isBnb } from "@/lib/network-choice"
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

export function Checklist({ steps, title = "Get started" }: { steps: Step[]; title?: string }) {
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

const HOW_IT_WORKS = [
  ["Create an agent", "Give it a separate vault controlled by your wallet."],
  ["Set guardrails", "Choose a budget, trusted recipients, apps and approval limits."],
  ["Connect and fund", "Share the setup file with your agent and add funds when you’re ready."],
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
  return <WalletIntro connect={() => void t.connectWallet()} busy={t.busy.connect}
    status={t.status.connect && <StatusAlert status={t.status.connect} />} />
}

export function WalletIntro({connect,busy,status}: {
  connect: () => void
  busy?: boolean
  status?: React.ReactNode
}) {
  const bnb = isBnb(useTyphoon().settings.chainId)
  // On BNB Chain the owner's deposit is a public transfer; the agent then makes it private.
  const access: typeof WHO_SEES = bnb
    ? [...WHO_SEES.slice(0, 2), { who: "Everyone else", rules: [false, "Scrambled"], money: [false, "Scrambled once your agent makes a deposit private"] }]
    : WHO_SEES
  return (
    <div className="flex flex-col gap-6">
      <WalletBanner>
        <span className="flex items-center gap-2 text-sm font-medium text-blue-100">
          <LockKeyholeIcon className="size-4" aria-hidden /> Typhoon on {bnb ? "BNB Chain testnet" : "Starknet"}
        </span>
        <div>
          <h1 className="display text-3xl leading-tight sm:text-[2.375rem]">Your private agent wallets</h1>
          <p className="mt-2 max-w-[48ch] text-[0.9375rem] leading-relaxed text-blue-100">
            {bnb ? "Connect your wallet to set limits on private WBNB transfers and review activity. Use test funds only." : "Connect your wallet to see balances, review transactions and control what each AI agent can do."}
          </p>
        </div>
        <Button size="lg" className="h-11 self-start rounded-full bg-white px-5 font-semibold text-slate-950 hover:bg-blue-50" onClick={connect} disabled={busy}>
          {busy ? <Spinner /> : <WalletIcon />}
          Connect wallet
        </Button>
      </WalletBanner>
      {status}
      <div className="grid items-stretch gap-5 @4xl/main:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <GuardrailPreview bnb={bnb} />
        <section aria-labelledby="how-title" className="surface flex flex-col p-5 sm:p-6">
          <h2 id="how-title" className="heading text-lg">Set up your first agent</h2>
          <ol className="my-5 flex flex-1 flex-col justify-between gap-4">
            {HOW_IT_WORKS.map(([title, body], i) => (
              <li key={title} className="flex gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-signal/10 text-sm font-semibold text-signal">{i + 1}</span>
                <div>
                  <h3 className="text-sm font-semibold">{title}</h3>
                  <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted-foreground">{bnb && i === 1 ? "Set WBNB limits and allowed recipients for private transfers. Trading, DeFi and real-world spending are coming soon." : body}</p>
                </div>
              </li>
            ))}
          </ol>
          <a className="inline-flex min-h-9 items-center gap-2 self-start text-sm font-semibold text-signal hover:underline" href={hrefOf("developer")}>
            Open setup guide <ArrowRightIcon className="size-4" aria-hidden />
          </a>
        </section>
      </div>
      <section aria-labelledby="who-title" className="grid gap-6 @4xl/main:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] @4xl/main:gap-14">
        <div className="flex flex-col gap-2">
          <h2 id="who-title" className="heading text-xl leading-7">
            Who can see what
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {bnb ? "Your agent’s balance and rules stay private. The deposits you send it are public until it makes them private." : "Your vault balance and rules stay private. Public withdrawals reveal the amount and recipient."}
          </p>
        </div>
        <ul className="surface flex flex-col sm:hidden">
          {access.map((r) => (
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
              {access.map((r) => (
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

/** A link to the transaction on a public block explorer (Voyager, or BscScan on BNB Chain). */
function txUrl(chainId: string, hash: string): string {
  if (isBnb(chainId)) return `https://testnet.bscscan.com/tx/${hash}`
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
      <SectionHead id="activity-title" title="Your activity" note="Wallet actions in this tab" />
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
                <AgentAvatar index={v.index} avatar={v.avatar} />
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

const destinations = [
  { page: "history", icon: HistoryIcon, label: "History" },
  { page: "positions", icon: BlocksIcon, label: "DeFi positions" },
  { page: "spending", icon: CreditCardIcon, label: "Real-world spending" },
  { page: "trading", icon: CandlestickChartIcon, label: "Trading" },
] as const

function AgentStatusPanel() {
  const t = useTyphoon()
  const s = t.session
  const info = s.info!
  const name = t.vaultLabel
  const paused = info.paused
  const noAgent = info.agentPublicKey === 0n
  const guarded = Boolean(s.version)
  // Reflect registry-wide pauses as well as the selected agent’s state.
  const halted = Boolean(s.registryState?.agentsPaused)
  const tradingOnly = s.trading?.view.rules.noWithdrawals

  type State = { tone: "success" | "warning"; icon: LucideIcon; title: string; lede: string }
  const state = ((): State => {
    if (!guarded)
      return {
        tone: "warning",
        icon: ShieldAlertIcon,
        title: "Can’t pay yet",
        lede: "Set guardrails before this agent can move funds.",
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
    if (s.limits?.blockedBy === "TY_AGENT_EXPIRED")
      return { tone: "warning", icon: ShieldAlertIcon, title: "Guardrails expired", lede: "Update the end date to allow payments again." }
    if (s.limits?.blockedBy === "TY_RATE_LIMIT_EXCEEDED")
      return { tone: "warning", icon: ShieldAlertIcon, title: "Payment limit reached", lede: "No more payments until the next period." }
    if (tradingOnly)
      return { tone: "success", icon: ShieldCheckIcon, title: "Trading only", lede: "Transfers, withdrawals and purchases are disabled." }
    return {
      tone: "success",
      icon: ShieldCheckIcon,
      title: "Guardrails set",
      lede: "Typhoon checks each transaction against your saved rules.",
    }
  })()
  const copyAddress = () =>
    void navigator.clipboard.writeText(hex(s.vault!)).then(
      () => toast.success(`${name}’s address copied`),
      () => toast.error("Could not copy the address")
    )

  const Icon = state.icon
  const busy = t.busy.controls

  return (
    <section className="flex flex-col gap-4" aria-labelledby="agent-state-title">
      <div className="surface overflow-hidden">
        <WalletBanner>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <AgentAvatar index={s.vaultIndex ?? 0} avatar={s.vaults?.find((v) => v.index === s.vaultIndex)?.avatar} size="lg" />
            <h2 id="agent-state-title" className="min-w-0 text-xl font-semibold wrap-anywhere">{name}</h2>
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" onClick={copyAddress}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 font-mono text-xs text-blue-100 hover:bg-white/10 focus-visible:ring-2" translate="no">
                  <span className="sr-only">Copy agent address</span>
                  {short(s.vault!)} <CopyIcon className="size-3.5" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent>Copy agent address</TooltipContent>
            </Tooltip>
          </div>
          <VaultBalances banner />
          <div className="flex flex-wrap gap-2 max-[370px]:[&_a]:px-2.5 max-[370px]:[&_svg]:hidden">
            <Button asChild className="h-10 rounded-full bg-white text-slate-950 hover:bg-blue-50">
              <a href={hrefOf("funding")}><CoinsIcon />Add funds</a>
            </Button>
            {guarded && (
              <Button asChild variant="ghost" className="h-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white">
                <a href={hrefOf("guardrails")}><ShieldCheckIcon />Guardrails</a>
              </Button>
            )}
          </div>
        </WalletBanner>
        <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-7">
          <div className="flex min-w-0 flex-1 basis-60 items-start gap-3">
            <Icon className={cn("mt-0.5 size-5 shrink-0", state.tone === "success" ? "text-success" : "text-warning")} aria-hidden />
            <div>
              <p className="text-sm font-semibold">{state.title}</p>
              <p className="text-[0.8125rem] leading-5 text-muted-foreground">{state.lede}</p>
            </div>
          </div>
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
        </div>
        {guarded && s.limits && (
          <dl className="grid gap-3 border-t bg-muted/30 px-5 py-4 text-sm sm:px-7 @xl/main:grid-cols-3">
            {[
              ["Transactions this period", s.limits.maxPaymentsPerWindow
                ? `${s.limits.paymentsThisWindow} of ${s.limits.maxPaymentsPerWindow}`
                : `${s.limits.paymentsThisWindow} · No count limit`],
              ["Wallet recipients", tradingOnly ? "Trading only" : s.limits.recipients
                ? `${s.limits.recipients.length} on your list`
                : "Any wallet"],
              ["Public withdrawals", !tradingOnly && s.limits.allowWithdraw ? "Enabled" : "Disabled"],
            ].map(([label, value]) => (
              <div key={label} className="flex flex-wrap justify-between gap-x-2 @xl/main:flex-col">
                <dt className="text-[0.8125rem] text-muted-foreground">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      <nav aria-label="Agent shortcuts" className="surface grid grid-cols-2 gap-px overflow-hidden bg-border @2xl/main:grid-cols-4">
        {destinations.map(({ page, icon: Shortcut, label }) => (
          <a key={page} href={hrefOf(page)} className="flex min-h-16 flex-col items-center justify-center gap-2 bg-card px-2 py-3 text-center text-[0.8125rem] font-medium transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @4xl/main:flex-row">
            <Shortcut className="size-5 text-steel" aria-hidden />{label}
          </a>
        ))}
      </nav>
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
        className="grid-cols-[minmax(0,1fr)_auto] pb-0 lg:pb-0 [&>div]:col-start-2 [&>div]:row-start-1"
        title="Overview"
        actions={<RefreshButton busy={refreshing} onClick={refresh} />}
      />

      {ready ? (
        <>
          <AgentStatusPanel />
          <StatusAlert status={t.status.controls} />
        </>
      ) : (
        <FirstAgent />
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
  if (t.locked) return <LockedEmpty />
  return <Home />
}

export function FirstAgent() {
  const bnb = isBnb(useTyphoon().settings.chainId)
  return (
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
                {bnb ? "Each agent gets its own account that only your wallet controls. You can add multiple private agents and one linked agent per wallet on BNB Chain testnet." : "Each agent gets its own account that only your wallet controls. Add as many as you like."}
              </p>
            </div>
            <Button asChild>
              <a href={hrefOf("vault")}>Add an agent</a>
            </Button>
          </div>
        </section>
  )
}
