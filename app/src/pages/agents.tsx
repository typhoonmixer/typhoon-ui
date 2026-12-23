import {
  CheckIcon,
  ChevronRightIcon,
  CoinsIcon,
  FileKeyIcon,
  HistoryIcon,
  LayoutListIcon,
  LinkIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react"
import * as React from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { cleanAgentLabel, defaultAvatar, type AvatarCode } from "@/lib/agent-profile"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Address } from "@/components/typhoon/address"
import { AgentAvatar, AvatarPicker } from "@/components/typhoon/agent-avatar"
import { addAgent, useSwitchAgent } from "@/components/typhoon/agent-switch"
import { ConnectEmpty, LockedEmpty, PageSkeleton, UnsupportedNetwork } from "@/components/typhoon/gate"
import { HandoffCard } from "@/components/typhoon/handoff-card"
import { PageHeader, Panel } from "@/components/typhoon/layout"
import { RefreshButton } from "@/components/typhoon/refresh-button"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { StatusDial } from "@/components/typhoon/storm"
import { agentStatus, fleetLine } from "@/lib/agents"
import { hrefOf } from "@/lib/router"
import { defaultVaultLabel, useTyphoon, type VaultEntry } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"
import { AgentActions, AgentControls } from "@/pages/agent"
import { AgentHistory } from "@/pages/agent-history"
import { RegistrationAlert } from "@/pages/vault"

/** Save both fields with one owner action. Browsing icons and cancelling are local. */
function AgentTitle({ vault }: { vault: VaultEntry }) {
  const t = useTyphoon()
  const [open, setOpen] = React.useState(false)
  const [name, setName] = React.useState(vault.label)
  const [avatar, setAvatar] = React.useState<AvatarCode>(vault.avatar ?? defaultAvatar(vault.index))
  const [saving, setSaving] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const clean = cleanAgentLabel(name) || defaultVaultLabel(vault.index)
  const changed = clean !== vault.label || avatar !== vault.avatar
  const busy = saving || t.busy.controls
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!changed || busy) return
    setSaving(true)
    setFailed(false)
    const saved = await t.saveAgentProfile(vault.index, clean, avatar)
    setSaving(false)
    if (saved) setOpen(false)
    else setFailed(true)
  }
  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (saving) return
      if (next) {
        setName(vault.label)
        setAvatar(vault.avatar ?? defaultAvatar(vault.index))
        setFailed(false)
      }
      setOpen(next)
    }}>
      <h2 className="heading min-w-0 text-[1.375rem] leading-8">
        <DialogTrigger asChild>
          <button type="button" disabled={busy} aria-label={`Edit name and avatar for ${vault.label}`}
            className="group flex max-w-full items-center gap-3 rounded-xl text-left focus-visible:ring-2 focus-visible:ring-ring">
            <AgentAvatar index={vault.index} avatar={vault.avatar} size="xl" />
            <span className="truncate">{vault.label}</span>
            <PencilIcon className="size-4 shrink-0 text-faint group-hover:text-signal" aria-hidden />
          </button>
        </DialogTrigger>
      </h2>
      <DialogContent className="max-h-[90dvh] overflow-y-auto p-5 sm:max-w-[28rem]" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>Edit agent</DialogTitle>
          <DialogDescription>Save the name and avatar together in your agent’s encrypted on-chain profile.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="flex min-w-0 flex-col gap-5">
          <div className="flex items-center gap-3">
            <AgentAvatar index={vault.index} avatar={avatar} size="xl" className="mt-5" />
            <label className="flex min-w-0 flex-1 flex-col gap-1.5 font-medium">
              Agent name
              <Input name="agent-name" autoComplete="off" spellCheck={false} value={name} maxLength={40}
                placeholder={defaultVaultLabel(vault.index)} disabled={saving} onChange={(e) => setName(e.target.value)} />
            </label>
          </div>
          <AvatarPicker value={avatar} onChange={setAvatar} disabled={saving} />
          {failed && <StatusAlert status={t.status.controls?.kind === "err" ? t.status.controls :
            { kind: "err", text: "Couldn’t confirm this change. Refresh your agents before trying again." }} />}
          <DialogFooter className="-mx-5 -mb-5 flex-row justify-end">
            <Button type="button" variant="outline" disabled={saving} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={!changed || busy}>
              {saving && <Spinner />}{saving ? "Saving…" : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// Columns follow the list's own width: name and status on phones, then guardrails, then access key.
const ROW_COLS =
  "grid-cols-[minmax(0,1fr)_auto] @xl:grid-cols-[minmax(0,1.6fr)_minmax(7rem,0.9fr)_minmax(5.5rem,0.9fr)_6.5rem] @3xl:grid-cols-[minmax(0,1.6fr)_minmax(7rem,0.9fr)_minmax(5.5rem,0.9fr)_minmax(5.5rem,0.9fr)_6.5rem]"

/** One agent in the list: the whole row selects it. */
function AgentRow({
  vault,
  selected,
  pending,
  onSelect,
}: {
  vault: VaultEntry
  selected: boolean
  pending: boolean
  onSelect: (index: number) => void
}) {
  const status = agentStatus(vault)
  const guarded = vault.guardrailsVersion > 0n
  return (
    <li data-testid={`agent-card-${vault.index}`} className="border-b last:border-b-0">
      <button
        type="button"
        aria-current={selected ? "true" : undefined}
        onClick={() => !selected && onSelect(vault.index)}
        className={cn(
          "group relative grid min-h-16 w-full items-center gap-x-4 px-5 py-3 text-left transition-colors focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
          ROW_COLS,
          selected ? "cursor-default bg-muted/45" : "hover:bg-muted/30"
        )}
      >
        {selected && <span className="absolute inset-y-2.5 left-0 w-0.5 rounded-full bg-signal" aria-hidden />}
        <span className="flex min-w-0 items-center gap-3">
          <AgentAvatar index={vault.index} avatar={vault.avatar} />
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-sm font-medium">{vault.label}</span>
              {vault.linked && (
                <span title="Linked to your wallet" className="flex shrink-0 text-muted-foreground">
                  <LinkIcon className="size-3.5" aria-hidden />
                  <span className="sr-only">(linked to your wallet)</span>
                </span>
              )}
            </span>
            <span className="truncate text-xs text-muted-foreground @xl:hidden">
              {status.word}
              {!guarded && ", no guardrails"}
            </span>
          </span>
        </span>
        <span className="hidden @xl:block">
          <Badge variant={status.variant}>{status.word}</Badge>
        </span>
        <span className="hidden items-center gap-1.5 text-sm whitespace-nowrap @xl:flex">
          {guarded ? (
            <>
              <ShieldCheckIcon className="size-4 text-success" aria-hidden />
              Set
            </>
          ) : (
            <span className="flex items-center gap-1.5 text-warning">
              <ShieldAlertIcon className="size-4" aria-hidden />
              Not set
            </span>
          )}
        </span>
        <span className={cn("hidden text-sm whitespace-nowrap @3xl:block", !vault.hasAgent && "text-warning")}>
          {vault.hasAgent ? "In place" : "Missing"}
        </span>
        <span className="flex items-center justify-end gap-1 text-xs font-medium text-muted-foreground">
          {pending ? (
            <Spinner className="size-4" />
          ) : selected ? (
            <>
              <CheckIcon className="size-3.5 text-signal" aria-hidden />
              Selected
            </>
          ) : (
            <>
              <span className="hidden opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 @xl:inline">
                Open
              </span>
              <ChevronRightIcon className="size-4 text-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
            </>
          )}
        </span>
      </button>
    </li>
  )
}

function AgentList({
  vaults,
  pending,
  onSelect,
}: {
  vaults: VaultEntry[]
  pending?: number
  onSelect: (index: number) => void
}) {
  const t = useTyphoon()
  return (
    <section className="surface @container overflow-hidden" aria-label="Your agents">
      <div
        className={cn("hidden gap-x-4 border-b bg-muted/40 px-5 py-2 text-xs font-medium text-muted-foreground @xl:grid", ROW_COLS)}
        aria-hidden
      >
        <span>Agent</span>
        <span>Status</span>
        <span>Guardrails</span>
        <span className="hidden @3xl:block">Access key</span>
        <span />
      </div>
      <ul className="flex flex-col">
        {vaults.map((v) => (
          <AgentRow
            key={v.index}
            vault={v}
            selected={v.index === t.session.vaultIndex}
            pending={pending === v.index}
            onSelect={onSelect}
          />
        ))}
      </ul>
    </section>
  )
}

const TAB = "h-8 flex-none gap-2 rounded-md px-3.5 data-[state=active]:bg-muted data-[state=active]:shadow-sm"
const TAB_PANEL =
  "min-w-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"

/** Everything about the selected agent, under the list: its name, its address, its settings and its history. */
function SelectedAgent({ switching }: { switching: boolean }) {
  const t = useTyphoon()
  const s = t.session
  const entry = s.vaults?.find((v) => v.index === s.vaultIndex)
  if (switching || !entry || !s.info || s.vault === undefined) return <PageSkeleton layout="agent" label="Loading this agent" />
  const status = agentStatus(entry)
  return (
    <section
      id="selected-agent"
      className="@container flex scroll-mt-20 flex-col gap-5"
      data-testid="selected-agent"
      aria-label={entry.label}
    >
      <div className="flex flex-col gap-4 pt-4">
        <div className="flex min-w-0 flex-col gap-2">
          <AgentTitle key={entry.address.toString()} vault={entry} />
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 sm:ml-[3.75rem] sm:-mt-2">
              <Badge variant={status.variant}>{status.word}</Badge>
              {entry.linked && (
                <Badge variant="outline" title="Your wallet is shown publicly as this agent’s owner. Its payments stay private.">
                  <LinkIcon aria-hidden />
                  Linked to your wallet
                </Badge>
              )}
              <Address value={s.vault} className="text-muted-foreground [&_code]:text-xs" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" asChild>
            <a href={hrefOf("guardrails")}>
              <ShieldCheckIcon data-icon="inline-start" />
              {entry.guardrailsVersion > 0n ? "Guardrails" : "Set guardrails"}
            </a>
          </Button>
          <Button variant="outline" asChild>
            <a href={hrefOf("funding")}>
              <CoinsIcon data-icon="inline-start" />
              Add funds
            </a>
          </Button>
          {entry.hasAgent && (
            <Button
              variant="outline"
              onClick={() => void t.recoverKeys()}
              disabled={t.busy.keys}
              title={`The file ${entry.label} installs its skill with. Typhoon never keeps a copy.`}
            >
              {t.busy.keys ? <Spinner data-icon="inline-start" /> : <FileKeyIcon data-icon="inline-start" />}
              Download setup file
            </Button>
          )}
          <AgentActions />
        </div>
      </div>
      <StatusAlert status={t.status.keys} />
      <HandoffCard />
      <RegistrationAlert />
      <Tabs defaultValue="details" className="gap-5">
        <TabsList aria-label={`${entry.label} sections`} className="h-10 w-fit gap-1 rounded-lg border bg-card p-1">
          <TabsTrigger value="details" className={TAB}>
            <LayoutListIcon />
            Details
          </TabsTrigger>
          <TabsTrigger value="history" className={TAB}>
            <HistoryIcon />
            History
          </TabsTrigger>
        </TabsList>
        <TabsContent value="details" className={TAB_PANEL}>
          <AgentControls />
        </TabsContent>
        <TabsContent value="history" className={TAB_PANEL}>
          <AgentHistory />
        </TabsContent>
      </Tabs>
    </section>
  )
}

function AgentsSkeleton() {
  return (
    <div className="flex flex-col gap-8">
      <Panel className="flex flex-col" aria-hidden>
        <div className="h-8 border-b bg-muted/40" />
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex min-h-16 items-center gap-3 border-b px-5 py-3 last:border-b-0">
            <Skeleton className="size-8 rounded-[9px]" />
            <Skeleton className="h-3.5 w-40" />
            <Skeleton className="ml-auto h-5 w-16 rounded-full" />
          </div>
        ))}
      </Panel>
      <PageSkeleton layout="agent" label="Loading your agents" />
    </div>
  )
}

function NoAgents() {
  return (
    <Panel className="flex flex-col items-center gap-5 px-6 py-12 text-center sm:py-16">
      <StatusDial tone="muted" className="size-24">
        <PlusIcon className="size-6 text-muted-foreground" aria-hidden />
      </StatusDial>
      <div className="flex max-w-[48ch] flex-col gap-2">
        <h2 className="heading text-xl leading-7">No agents yet</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Each agent gets its own account: its own money, its own guardrails and its own setup file. Add the first one to see it
          here.
        </p>
      </div>
      <Button asChild>
        <a href={hrefOf("vault")}>
          <PlusIcon data-icon="inline-start" />
          Add your first agent
        </a>
      </Button>
    </Panel>
  )
}

export function AgentsPage() {
  const t = useTyphoon()
  const vaults = t.session.vaults
  const switchTo = useSwitchAgent()
  const [pending, setPending] = React.useState<number | undefined>()
  const [refreshing, setRefreshing] = React.useState(false)

  const select = (index: number) => {
    setPending(index)
    void switchTo(index)
      .then((ok) => {
        if (ok) document.getElementById("selected-agent")?.scrollIntoView({ behavior: "smooth", block: "start" })
      })
      .finally(() => setPending(undefined))
  }
  const refresh = () => {
    setRefreshing(true)
    void t.refresh().finally(() => setRefreshing(false))
  }

  const failed = !vaults && t.status.connect?.kind === "err"
  let body: React.ReactNode
  if (!t.connected) body = <ConnectEmpty />
  else if (t.unsupportedNetwork) body = <UnsupportedNetwork />
  else if (t.loading) body = <AgentsSkeleton />
  else if (failed)
    body = (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription className="flex flex-col items-start gap-3">
          <span>
            <strong>We couldn’t load your agents.</strong> Check your connection, then try again.
          </span>
          <Button size="sm" variant="outline" onClick={refresh}>
            {refreshing ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    )
  else if (t.locked) body = <LockedEmpty />
  else if (!vaults) body = <AgentsSkeleton />
  else if (vaults.length === 0) body = <NoAgents />
  else
    body = (
      <div className="flex flex-col gap-8">
        <AgentList vaults={vaults} pending={pending} onSelect={select} />
        <SelectedAgent switching={pending !== undefined} />
      </div>
    )

  const ready = t.connected && !t.unsupportedNetwork && !t.loading
  const listed = ready && vaults && vaults.length > 0
  return (
    <div className="flex flex-col">
      <PageHeader
        title="Agents"
        description={
          listed ? (
            <span data-testid="summary">
              {vaults.length === 1 ? `1 agent. ${fleetLine(vaults)}` : fleetLine(vaults)}
            </span>
          ) : (
            "Each agent has its own money, guardrails and setup file, and can never touch another’s."
          )
        }
        actions={
          listed && (
            <>
              <RefreshButton busy={refreshing} onClick={refresh} />
              <Button onClick={() => addAgent(t)}>
                <PlusIcon data-icon="inline-start" />
                Add agent
              </Button>
            </>
          )
        }
      />
      {body}
    </div>
  )
}
