import { ArrowUpRightIcon, EyeOffIcon, LinkIcon, PlusIcon, WalletIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { defaultAvatar, type AvatarCode } from "@/lib/agent-profile"
import { AgentAvatar, AvatarPicker } from "@/components/typhoon/agent-avatar"
import { AgentSetupNotice, CreationPanel } from "@/components/typhoon/agent-setup"
import { ConnectEmpty, LockedEmpty, PageSkeleton, UnsupportedNetwork } from "@/components/typhoon/gate"
import { PageHeader, Section, SettingCard, Steps } from "@/components/typhoon/layout"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { navigate } from "@/lib/router"
import { cn } from "@/lib/utils"
import { isBnb } from "@/lib/network-choice"
import { type AgentMode, defaultVaultLabel, useTyphoon } from "@/lib/typhoon/store"

/**
 * The technical side of the vault (keys, contracts, fees, on-chain state) lives in
 * docs/VAULT.md, copied into public/docs by `npm run docs`. This page stays non-technical.
 */
const VAULT_DOCS = import.meta.env.BASE_URL + "docs/VAULT.md"
/** On BNB Chain testnet: how Typhoon runs inside Veil's compute transfer (EVM-next/README.md). */
const BNB_DOCS = "https://github.com/typhoonmixer/typhoon-agentic-wallet-evm/blob/main/README.md"

const link = "text-foreground underline decoration-faint underline-offset-4 hover:decoration-foreground"

/** How the agent uses its account, in plain words. */
const STEPS: [string, string][] = [
  [
    "You add money",
    "Your agent can only spend what you put in its account, never the rest of your wallet. Its balance stays private.",
  ],
  [
    "Your agent pays from it",
    "When your agent needs to pay someone, it pays straight from its account, using the setup file you give it.",
  ],
  [
    "Your rules check every payment",
    "How much, how often and to whom. A payment that breaks a rule never happens, even if your agent gets confused.",
  ],
]

/** What the wallet will ask for, and what a payment costs, in plain words (store.tsx `createVault`). */
function walletNote(hasSignature: boolean, first: boolean, agent: string): string {
  // The first agent's signature is asked once more, to check the wallet always signs it the same way.
  const signatures = (hasSignature ? 0 : 1) + (first ? 1 : 0)
  // The wallet pays Typhoon's fee for the agent (a linked agent is created in the same transaction).
  const parts = [
    ["", "sign once (free)", "sign twice (free)"][signatures],
    "approve one transaction",
  ].filter(Boolean)
  const asks = `Your wallet asks you to ${parts.join(" and ")}.`
  return `${asks} The 9.5 STRK fee pays the network gas fees and ${agent}’s STRK20 registration fee.`
}

const MODES: { value: AgentMode; title: string; body: string; Icon: typeof LinkIcon }[] = [
  {
    value: "private",
    title: "Private",
    body: "No one can tell this agent is yours, not even by looking at its account. Its payments are private.",
    Icon: EyeOffIcon,
  },
  {
    value: "linked",
    title: "Linked to my wallet",
    body: "Your wallet is shown publicly as this agent’s owner, for audits or compliance. Its payments stay private.",
    Icon: LinkIcon,
  },
]

/** Private or linked: chosen once, when the agent is created. */
function ModeChoice({
  value,
  onChange,
  disabled,
  linkedTaken,
}: {
  value: AgentMode
  onChange: (mode: AgentMode) => void
  disabled: boolean
  linkedTaken: boolean
}) {
  return (
    <fieldset className="flex flex-col gap-2" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">Who can see that it’s yours</legend>
      <div className="grid gap-2 @xl/main:grid-cols-2">
        {MODES.map(({ value: mode, title, body, Icon }) => (
          <label
            key={mode}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring",
              value === mode ? "border-foreground/40 bg-muted/45" : "hover:bg-muted/30"
            )}
          >
            <input
              type="radio"
              name="agent-mode"
              value={mode}
              disabled={linkedTaken && mode === "linked"}
              checked={value === mode}
              onChange={() => onChange(mode)}
              className="mt-1 accent-foreground"
            />
            <span className="flex flex-col gap-1">
              <span className="flex items-center gap-1.5 text-sm font-medium">
                <Icon className="size-4 text-muted-foreground" aria-hidden />
                {title}
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">{linkedTaken && mode === "linked" ? "This wallet already has a linked agent. Choose Private to add another agent." : body}</span>
            </span>
          </label>
        ))}
      </div>
      <span className="text-xs text-muted-foreground">You can’t change this after the agent is created.</span>
    </fieldset>
  )
}

function CreateVault() {
  const t = useTyphoon()
  const count = t.session.vaults?.length ?? 0
  const another = count > 0
  const [name, setName] = React.useState("")
  const [avatar, setAvatar] = React.useState<AvatarCode>(() => defaultAvatar(count))
  const bnb = isBnb(t.settings.chainId)
  const [mode, setMode] = React.useState<AgentMode>("private")
  const linkedTaken = bnb && Boolean(t.session.vaults?.some((v) => v.linked))
  const agentName = name.trim() || defaultVaultLabel(count)
  const busy = t.busy.vault || t.creation?.state === "running"
  const c = t.creation
  const showProgress = c !== undefined && (c.state === "running" || (c.state === "error" && c.created))
  return (
    <AgentCreationForm count={count} name={name} setName={setName} avatar={avatar} setAvatar={setAvatar}
      busy={busy} mode={mode} setMode={setMode}
      bnb={bnb} linkedTaken={linkedTaken} blocked={linkedTaken && mode === "linked"}
      note={
        bnb
          ? mode === "private"
            ? (another ? "Typhoon uses your saved signature. " : "Confirm your identity in your wallet for free. ") +
              "Typhoon pays the network fee, so your wallet never appears on-chain. Smart contract wallets aren’t supported yet."
            : `Your wallet asks you to sign ${another ? "once" : "twice"} (free) and approve one transaction, paid in test BNB. Smart contract wallets aren’t supported yet.`
          : walletNote(Boolean(t.session.seed), count === 0, agentName) + " Multisig and passkey wallets aren’t supported yet."
      }
      onCreate={() => void t.createVault(name, mode, avatar)}
      onCancel={another ? () => { t.setCreatingVault(false); navigate("agents") } : undefined}
      progress={showProgress && <CreationPanel />}
      status={<StatusAlert status={t.status.vault} />} />
  )
}

export function AgentCreationHeader({another = false}: {another?: boolean}) {
  return <PageHeader
    title={another ? "Add another agent" : "Add your first agent"}
    description="Each agent gets its own account with its own money, guardrails and setup file. Agents can never spend from each other."
  />
}

export function AgentCreationForm({
  count, name, setName, avatar, setAvatar, busy, mode, setMode, note, onCreate, onCancel, progress, status, bnb = false, blocked = false, linkedTaken = false,
}: {
  count: number
  name: string
  setName: (name: string) => void
  avatar: AvatarCode
  setAvatar: (avatar: AvatarCode) => void
  busy: boolean
  mode: AgentMode
  setMode: (mode: AgentMode) => void
  note: React.ReactNode
  onCreate: () => void
  onCancel?: () => void
  progress?: React.ReactNode
  status?: React.ReactNode
  bnb?: boolean
  linkedTaken?: boolean
  blocked?: boolean
}) {
  const agentName = name.trim() || defaultVaultLabel(count)
  return (
    <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
      {progress ? (
        progress
      ) : (
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && !blocked) onCreate()
        }}
      >
        {bnb && status && <div className="mb-3 empty:hidden">{status}</div>}
        <SettingCard
          id="agent-details"
          level={2}
          title="Agent details"
          description="Only your wallet’s signature can change its rules, pause it or replace its key."
          note={
            <span className="flex items-start gap-2">
              <WalletIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
              <span>
                {note}
              </span>
            </span>
          }
          action={
            <>
              {onCancel && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onCancel}
                  disabled={busy}
                >
                  Cancel
                </Button>
              )}
              <Button type="submit" disabled={busy || blocked}>
                {busy ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
                {busy ? `Creating ${agentName}…` : `Create ${agentName}`}
              </Button>
            </>
          }
        >
          <div className="flex items-start gap-4">
            <AgentAvatar index={count} avatar={avatar} size="xl" className="mt-6" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <label htmlFor="agent-name" className="text-sm font-medium">
                Agent name
              </label>
              <Input
                id="agent-name"
                name="agent-name"
                value={name}
                maxLength={40}
                autoComplete="off"
                spellCheck={false}
                placeholder={defaultVaultLabel(count)}
                className="h-10 max-w-md"
                aria-describedby="agent-name-hint"
                onChange={(e) => setName(e.target.value)}
              />
              <span id="agent-name-hint" className="text-xs text-muted-foreground">
                Your wallet encrypts the name and avatar together. You can edit both later.
              </span>
            </div>
          </div>
          <AvatarPicker value={avatar} onChange={setAvatar} disabled={busy} />
          <ModeChoice value={mode} onChange={setMode} disabled={busy} linkedTaken={linkedTaken} />
          {!bnb && status}
        </SettingCard>
      </form>
      )}
      <Section title="How it works" description="Three things to know before you start.">
        <div className="flex flex-col gap-5">
          <Steps items={STEPS.map(([title, body]) => ({ title, body }))} />
          <p className="border-t pt-4 text-[0.8125rem] leading-relaxed text-muted-foreground">
            Curious how it works under the hood? Read the{" "}
            <a href={bnb ? BNB_DOCS : VAULT_DOCS} target="_blank" rel="noreferrer" className={link}>
              technical guide
              <ArrowUpRightIcon className="ml-0.5 inline size-3.5 align-[-0.125em]" aria-hidden />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
            .
          </p>
        </div>
      </Section>
    </div>
  )
}

/** The selected agent's setup state (see AgentSetupNotice): kept under this name for its callers. */
export function RegistrationAlert() {
  return <AgentSetupNotice />
}

/**
 * The vault page is where an agent is added (one vault per agent). Everything about an existing
 * agent is on the Agents page, so with nothing to add this page sends the owner there.
 */
export function VaultPage() {
  const t = useTyphoon()
  const hasVault = t.session.vault !== undefined
  const count = t.session.vaults?.length ?? 0
  // An agent being set up stays on this page until it's ready (or stopped after its account).
  const c = t.creation
  const settingUp = c !== undefined && (c.state === "running" || (c.state === "error" && c.created))
  const creating = (isBnb(t.settings.chainId) && c?.state === "error") || count === 0 || !hasVault || t.session.creatingVault === true || settingUp
  const ready = t.connected && !t.unsupportedNetwork && !t.loading
  const leave = ready && !creating && t.session.vaults !== undefined
  React.useEffect(() => {
    if (leave) navigate("agents")
  }, [leave])
  // Ready: on to the new agent, with its setup file.
  const finished = c?.state === "done"
  React.useEffect(() => {
    if (!finished) return
    t.clearCreation()
    t.setCreatingVault(false)
    navigate("agents")
  }, [finished, t])
  const body = !t.connected ? (
    <ConnectEmpty />
  ) : t.unsupportedNetwork ? (
    <UnsupportedNetwork />
  ) : (t.loading && !settingUp) || leave || finished ? (
    <PageSkeleton />
  ) : t.locked && !settingUp ? (
    <LockedEmpty />
  ) : (
    <CreateVault />
  )
  return (
    <div className="flex flex-col">
      <AgentCreationHeader another={ready && count > 0} />
      {body}
    </div>
  )
}
