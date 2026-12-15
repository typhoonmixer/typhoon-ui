import { GlobeIcon, LockKeyholeIcon, PlusIcon, WalletIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { hrefOf } from "@/lib/router"
import { useTyphoon } from "@/lib/typhoon/store"
import { Panel } from "./layout"
import { StatusDial } from "./storm"

/** A field: its label over its input. */
function FieldBones() {
  return (
    <div className="flex flex-col gap-2">
      <Skeleton className="h-3 w-24" />
      <Skeleton className="h-10 w-full rounded-lg" />
    </div>
  )
}

/** A card of rows: a title, then name-and-value lines, like the agents list or recent activity. */
function ListBones({ rows, avatar = false }: { rows: number; avatar?: boolean }) {
  return (
    <div className="surface flex flex-col overflow-hidden">
      <div className="flex flex-col gap-2 px-5 pt-5 pb-4">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-3 w-48" />
      </div>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex min-h-14 items-center gap-3 border-t px-5 py-3">
          {avatar ? <Skeleton className="size-8 rounded-[9px]" /> : <Skeleton className="size-4 rounded-full" />}
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-3.5 w-2/5 max-w-44" />
            <Skeleton className="h-3 w-1/4 max-w-28" />
          </div>
          <Skeleton className="h-5 w-14 rounded-full" />
        </div>
      ))}
    </div>
  )
}

/** The Overview's shape: the status panel with its four facts, then agents and activity. */
function OverviewBones() {
  return (
    <div className="flex flex-col gap-6">
      <div className="surface @container overflow-hidden">
        <div className="grid gap-6 p-5 @lg:grid-cols-[auto_minmax(0,1fr)] @lg:items-center @lg:gap-x-7 @lg:gap-y-5 @lg:p-7 @4xl:grid-cols-[auto_minmax(0,1fr)_15.5rem]">
          <StatusDial tone="muted" className="size-24 animate-pulse opacity-60 motion-reduce:animate-none @lg:row-span-2 @lg:size-28 @4xl:row-span-1" />
          <div className="flex min-w-0 flex-col gap-3">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-8 w-64 max-w-full" />
            <Skeleton className="h-3.5 w-full max-w-md" />
            <Skeleton className="h-3.5 w-2/3 max-w-xs" />
          </div>
          <div className="flex flex-col gap-2 @lg:flex-row @4xl:col-start-3 @4xl:row-start-1 @4xl:flex-col">
            <Skeleton className="h-9 w-full rounded-lg @lg:w-40 @4xl:w-full" />
            <div className="flex gap-2">
              <Skeleton className="h-9 flex-1 rounded-lg @lg:w-28 @lg:flex-none @4xl:flex-1" />
              <Skeleton className="h-9 flex-1 rounded-lg @lg:w-28 @lg:flex-none @4xl:flex-1" />
            </div>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-px border-t bg-border @lg:grid-cols-3">
          {Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="flex flex-col gap-2 bg-card px-4 py-4 sm:px-6">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-32" />
            </div>
          ))}
        </div>
      </div>
      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <ListBones rows={3} avatar />
        <ListBones rows={4} />
      </div>
    </div>
  )
}

/** A form page's shape: two cards of fields, and the summary column beside them on wide screens. */
function FormBones() {
  return (
    <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex flex-col gap-5">
        {[0, 1].map((i) => (
          <div key={i} className="surface flex flex-col gap-5 p-5 sm:p-6">
            <div className="flex flex-col gap-2">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-3.5 w-full max-w-sm" />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <FieldBones />
              <FieldBones />
            </div>
          </div>
        ))}
      </div>
      <div className="surface flex flex-col gap-4 p-5">
        <Skeleton className="h-4 w-28" />
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex items-center justify-between gap-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-24" />
          </div>
        ))}
        <Skeleton className="mt-2 h-10 w-full rounded-lg" />
      </div>
    </div>
  )
}

/** The Funding page's shape: the two ways to add funds, the send panel, and the timeline beside them. */
function FundingBones() {
  return (
    <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex flex-col gap-4">
        <div className="grid gap-3 @xl/main:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="surface flex items-start gap-3.5 p-5">
              <Skeleton className="size-9 shrink-0 rounded-lg" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-36" />
                <Skeleton className="h-3 w-full max-w-56" />
                <Skeleton className="h-3 w-2/3 max-w-40" />
              </div>
            </div>
          ))}
        </div>
        <div className="surface flex flex-col gap-4 p-5 sm:p-6">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-10 w-full rounded-lg" />
        </div>
      </div>
      <div className="surface flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-44" />
        </div>
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="flex items-start gap-3">
            <Skeleton className="size-6 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5 w-32" />
              <Skeleton className="h-3 w-full max-w-48" />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** One agent's shape on the Agents page: its name and buttons, then its setting cards. */
function AgentBones() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-4">
          <Skeleton className="size-12 rounded-[13px]" />
          <div className="flex flex-col gap-2">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-36" />
          </div>
        </div>
        <div className="flex gap-2">
          <Skeleton className="h-9 w-32 rounded-lg" />
          <Skeleton className="h-9 w-28 rounded-lg" />
        </div>
      </div>
      {[0, 1].map((i) => (
        <div key={i} className="surface overflow-hidden">
          <div className="flex flex-col gap-2.5 p-5 sm:p-6">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3.5 w-full max-w-lg" />
            <Skeleton className="h-3.5 w-2/3 max-w-md" />
          </div>
          <div className="flex items-center justify-between gap-4 border-t bg-muted/35 px-5 py-3 sm:px-6">
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-9 w-36 rounded-lg" />
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * A page that is still loading, drawn in the shape of what's coming so nothing jumps when it
 * arrives. The page's own header stays in place above it.
 */
export function PageSkeleton({
  layout = "form",
  label = "Loading",
}: {
  layout?: "overview" | "form" | "agent" | "funding"
  label?: string
}) {
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">{label}…</span>
      {layout === "overview" ? (
        <OverviewBones />
      ) : layout === "agent" ? (
        <AgentBones />
      ) : layout === "funding" ? (
        <FundingBones />
      ) : (
        <FormBones />
      )}
    </div>
  )
}

/** A page that can't show yet: the reason, in plain words, and the one action that unblocks it. */
function Blocked({
  title,
  description,
  action,
  icon,
  tone = "muted",
}: {
  title: string
  description: string
  action: React.ReactNode
  icon: React.ReactNode
  tone?: "muted" | "warning"
}) {
  return (
    <Panel className="flex flex-col items-center gap-5 px-6 py-12 text-center sm:py-16" role="region" aria-labelledby="blocked-title">
      <StatusDial tone={tone} className="size-24">
        {icon}
      </StatusDial>
      <div className="flex max-w-[46ch] flex-col gap-2">
        <h2 id="blocked-title" className="heading text-xl leading-7 text-balance">
          {title}
        </h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {action}
    </Panel>
  )
}

export function ConnectEmpty({
  title = "Connect the wallet that owns your agents",
  description,
}: {
  title?: string
  description?: string
}) {
  const t = useTyphoon()
  if (t.restoring) return <PageSkeleton layout="form" label="Reconnecting your wallet" />
  return (
    <Blocked
      title={title}
      description={
        description ??
        "Your agents belong to your wallet. Only this wallet can change their guardrails, pause them or replace their keys."
      }
      icon={<WalletIcon className="size-6 text-muted-foreground" aria-hidden />}
      action={
        <Button onClick={() => void t.connectWallet()} disabled={t.busy.connect}>
          {t.busy.connect ? <Spinner data-icon="inline-start" /> : <WalletIcon data-icon="inline-start" />}
          Connect wallet
        </Button>
      }
    />
  )
}

/** Connected, but the one signature that finds and opens the agents was declined. */
export function LockedEmpty() {
  const t = useTyphoon()
  const busy = t.loading || t.busy.connect
  return (
    <Blocked
      title="Open your agents"
      description="Your agents aren’t linked to your wallet’s address, so only your signature can find them. It’s free and sends nothing."
      icon={<LockKeyholeIcon className="size-6 text-muted-foreground" aria-hidden />}
      action={
        <Button onClick={() => void t.unlock()} disabled={busy}>
          {busy ? <Spinner data-icon="inline-start" /> : <LockKeyholeIcon data-icon="inline-start" />}
          Open your agents
        </Button>
      }
    />
  )
}

export function NoVaultEmpty() {
  return (
    <Blocked
      title="Add your first agent"
      description="Each agent gets its own account: the money it can spend, its guardrails and its setup file. Add one to get started."
      icon={<PlusIcon className="size-6 text-muted-foreground" aria-hidden />}
      action={
        <Button asChild>
          <a href={hrefOf("vault")}>
            <PlusIcon data-icon="inline-start" />
            Add an agent
          </a>
        </Button>
      }
    />
  )
}

export function UnsupportedNetwork() {
  const t = useTyphoon()
  const id = t.settings.chainId
  const name = id === "SN_MAIN" ? "Mainnet" : id || "this network"
  return (
    <Blocked
      tone="warning"
      title={`Typhoon isn’t deployed on ${name} yet`}
      description="Switch your wallet to Sepolia to keep going. Nothing changes for your wallet or its funds."
      icon={<GlobeIcon className="size-6" aria-hidden />}
      action={
        <Button onClick={() => void t.switchToSepolia()} disabled={t.switching || t.busy.connect}>
          {t.switching && <Spinner data-icon="inline-start" />}
          Switch to Sepolia
        </Button>
      }
    />
  )
}

/**
 * Renders children only when a wallet is connected and a vault exists (the header names the agent
 * they act on and switches it); otherwise the right empty/loading state.
 */
export function RequireVault({
  children,
  skeleton = "form",
}: {
  children: React.ReactNode
  /** The shape to draw while the agent loads: the page's own layout. */
  skeleton?: "form" | "funding"
}) {
  const t = useTyphoon()
  if (!t.connected) return <ConnectEmpty />
  if (t.unsupportedNetwork) return <UnsupportedNetwork />
  if (t.loading) return <PageSkeleton layout={skeleton} />
  if (t.locked) return <LockedEmpty />
  const s = t.session
  if (s.vault === undefined || !s.info)
    // While switching agents the next one is still loading: not "no agent".
    return s.vaults?.length ? <PageSkeleton layout={skeleton} /> : <NoVaultEmpty />
  return <>{children}</>
}
