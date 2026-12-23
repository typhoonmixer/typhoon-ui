import {
  ArrowUpRightIcon,
  CoinsIcon,
  CopyIcon,
  DownloadIcon,
  LogOutIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "lucide-react"
import { Dashboard } from "@/App"
import { DashboardSidebar, NAV, PAGE_TITLES } from "@/components/app-sidebar"
import { DashboardHeader } from "@/components/site-header"
import { NetworkMenu } from "@/components/network-menu"
import { AgentAvatar, AvatarPicker } from "@/components/typhoon/agent-avatar"
import { PageHeader, Section } from "@/components/typhoon/layout"
import { RefreshButton } from "@/components/typhoon/refresh-button"
import { WalletBanner } from "@/components/typhoon/wallet-banner"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { decodeProfile } from "@/lib/agent-profile"
import { usePage } from "@/lib/router"
import { download, registry, scan, short, useBnb } from "@/hooks/use-bnb"
import deployment from "@/lib/bnb-testnet.json"
import { Checklist, FirstAgent, WalletIntro } from "./overview"

type State = ReturnType<typeof useBnb>
const items = NAV.map((item) => ({
  ...item,
  comingSoon: ["positions", "spending", "trading"].includes(item.page),
}))

function PaymentRules({
  state,
  create = false,
}: {
  state: State
  create?: boolean
}) {
  const fields = create ? state.draft : state.rules
  const update = create ? state.setDraft : state.setRules
  return (
    <Section
      title="Private transfer guardrails"
      description="Agents can only send private WBNB transfers. The budget resets every 86,400 blocks."
    >
      <fieldset disabled={!!state.busy} className="grid gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-2 text-sm font-medium">
            WBNB per transfer
            <Input
              inputMode="decimal"
              value={fields.perTx}
              onChange={(e) => update({ ...fields, perTx: e.target.value })}
            />
          </label>
          <label className="grid gap-2 text-sm font-medium">
            WBNB per 86,400 blocks
            <Input
              inputMode="decimal"
              value={fields.perWindow}
              onChange={(e) => update({ ...fields, perWindow: e.target.value })}
            />
          </label>
        </div>
        <label className="grid gap-2 text-sm font-medium">
          Allowed recipient vault
          <Input
            value={fields.recipient}
            placeholder="0x… (optional)"
            onChange={(e) => update({ ...fields, recipient: e.target.value })}
          />
          <span className="text-xs font-normal text-muted-foreground">
            Leave blank to allow all eligible recipients.
          </span>
        </label>
        <p className="text-sm text-muted-foreground">
          Public withdrawals by agents · Coming soon
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            disabled={create && !!state.setup}
            onClick={() => void state.run(create ? "create" : "save")}
          >
            <ShieldCheckIcon />
            {create ? "Create vault" : "Save guardrails"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {create
              ? "Your wallet pays for creation. These limits have no expiry."
              : "Previous transfers in this window still count."}
          </span>
        </div>
      </fieldset>
    </Section>
  )
}

function AgentList({ state }: { state: State }) {
  return (
    <Section
      title="Your agents"
      aside={!state.selected &&
        <Button asChild size="sm" variant="outline">
          <a href="#/vault">
            <PlusIcon />
            Add an agent
          </a>
        </Button>
      }
    >
      {Object.keys(state.agents).length === 0 && (
        <p className="text-sm text-muted-foreground">
          This wallet has no BNB testnet vault yet.
        </p>
      )}
      {Object.entries(state.agents).map(([address, name], index) => {
        const { label, avatar } = decodeProfile(name)
        return (
          <button
            key={address}
            disabled={!!state.busy}
            onClick={() => void state.run("open", address)}
            className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-muted"
          >
            <AgentAvatar index={index} avatar={avatar} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">
                {label}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                {short(address)}
              </span>
            </span>
            {state.selected?.address === address && (
              <span className="text-xs text-signal">Selected</span>
            )}
          </button>
        )
      })}
    </Section>
  )
}

function Activity({ state }: { state: State }) {
  const vault = state.selected
  return (
    <Section
      title="Recent activity"
      description={
        vault ? "Veil settlements in the last 1,000 blocks." : undefined
      }
    >
      {!vault ? (
        <p className="text-sm text-muted-foreground">
          Your agent’s activity will appear here.
        </p>
      ) : (
        <>
          {vault.events.map((event) => (
            <a
              key={event.hash}
              className="flex items-center justify-between gap-2 border-b py-3 text-sm hover:underline"
              href={scan + "/tx/" + event.hash}
              target="_blank"
              rel="noreferrer"
            >
              {event.title}
              <span className="font-mono text-xs text-muted-foreground">
                #{event.block}
              </span>
            </a>
          ))}
          {!vault.events.length && (
            <p className="text-sm text-muted-foreground">
              {vault.unavailable
                ? "Your wallet couldn’t load settlement logs."
                : "No recent settlements."}
            </p>
          )}
          <a
            className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-signal hover:underline"
            href={scan + "/address/" + vault.address}
            target="_blank"
            rel="noreferrer"
          >
            Vault on BscScan
            <ArrowUpRightIcon className="size-4" />
          </a>
        </>
      )}
    </Section>
  )
}

function Overview({ state }: { state: State }) {
  const { selected, profile, run } = state
  return (
    <>
      {selected ? (
        <div className="surface overflow-hidden">
          <WalletBanner>
            <div className="flex flex-wrap items-center gap-3">
              <AgentAvatar index={0} avatar={profile.avatar} size="lg" />
              <h2 className="min-w-0 text-xl font-semibold wrap-anywhere">
                {profile.label}
              </h2>
              <button
                className="inline-flex items-center gap-2 font-mono text-xs text-blue-100"
                onClick={() =>
                  void navigator.clipboard.writeText(selected.address)
                }
                title="Copy vault address"
              >
                {short(selected.address)} <CopyIcon className="size-3.5" />
              </button>
            </div>
            <div>
              <p className="text-sm text-blue-100">Public vault balance</p>
              <div className="display my-1 text-3xl wrap-anywhere sm:text-4xl">
                {selected.balance} WBNB
              </div>
              <p className="text-sm text-blue-100">
                Check shielded funds with your agent.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                asChild
                className="h-10 rounded-full bg-white text-slate-950 hover:bg-blue-50"
              >
                <a href="#/funding">
                  <CoinsIcon />
                  Add funds
                </a>
              </Button>
              <Button
                asChild
                variant="ghost"
                className="h-10 rounded-full bg-white/10 text-white hover:bg-white/20 hover:text-white"
              >
                <a href="#/guardrails">
                  <ShieldCheckIcon />
                  Guardrails
                </a>
              </Button>
            </div>
          </WalletBanner>
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 sm:px-7">
            <span className="flex items-center gap-2 text-sm font-medium">
              <ShieldCheckIcon className="size-5 text-steel" />
              {selected.paused ? "Payments paused" : "Guardrails set"}
            </span>
            <Button
              variant="outline"
              disabled={!!state.busy}
              onClick={() => void run("pause")}
            >
              {selected.paused ? <PlayIcon /> : <PauseIcon />}
              {selected.paused ? "Resume payments" : "Pause payments"}
            </Button>
          </div>
        </div>
      ) : (
        <FirstAgent bnb />
      )}
      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="grid min-w-0 gap-6">
          <AgentList state={state} />
          {!selected && (
            <Checklist
              steps={[
                { title: "Connect your wallet", done: true },
                {
                  title: "Add an agent and set guardrails",
                  done: false,
                  action: {
                    label: "Add an agent",
                    href: "#/vault",
                    icon: PlusIcon,
                  },
                },
                { title: "Share the setup file with your agent", done: false },
                { title: "Add WBNB to the vault", done: false },
              ]}
            />
          )}
        </div>
        <Activity state={state} />
      </div>
    </>
  )
}

function Funding({ state }: { state: State }) {
  const { amount, setAmount, session, selected, run, busy } = state
  return (
    <Section
      title="Fund your agent"
      description="Wrap faucet tBNB in your wallet, then send WBNB to this vault. Keep some tBNB for gas."
    >
      <div className="grid gap-5 text-sm">
        <div>
          <p className="text-muted-foreground">Your wallet</p>
          <p className="font-medium wrap-anywhere">
            {session?.balance} tBNB · {session?.wrapped} WBNB
          </p>
          <a
            href="https://www.bnbchain.org/en/testnet-faucet"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-signal hover:underline"
          >
            BNB testnet faucet
            <ArrowUpRightIcon className="size-4" />
          </a>
        </div>
        <div className="border-y py-4">
          <p className="text-muted-foreground">Public vault balance</p>
          <p className="font-semibold wrap-anywhere">
            {selected?.balance} WBNB
          </p>
          <p className="mt-1 font-mono text-xs break-all">
            {selected?.address}
          </p>
        </div>
        <label className="grid gap-2 font-medium">
          Amount
          <Input
            inputMode="decimal"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!amount || !!busy}
            onClick={() => void run("wrap")}
          >
            Wrap tBNB
          </Button>
          <Button disabled={!amount || !!busy} onClick={() => void run("fund")}>
            Send WBNB
          </Button>
        </div>
        <p className="text-muted-foreground">
          Funding is public. Your agent shields the WBNB in Veil.
        </p>
      </div>
    </Section>
  )
}

export default function BnbWallet() {
  const route = usePage()
  const page =
    route === "vault" ||
    items.some((item) => !item.comingSoon && item.page === route)
      ? route
      : "overview"
  const state = useBnb()
  const {
    session,
    selected,
    profile,
    run,
    busy,
    setup,
    setSetup,
    message,
    tx,
  } = state
  const disabled = !!busy
  const connect = () => void run("connect")
  const agent = selected ? (
    <>
      <AgentAvatar index={0} avatar={profile.avatar} size="xs" />
      <span className="truncate text-sidebar-foreground">{profile.label}</span>
    </>
  ) : (
    "Selected agent"
  )
  const needsAgent = ["guardrails", "funding", "history"].includes(page)
  const sidebar = (
    <DashboardSidebar
      current={page}
      items={items}
      count={Object.keys(state.agents).length}
      agent={agent}
      network={
        <div className="flex items-center gap-2 px-2 pb-1 text-xs group-data-[collapsible=icon]:hidden">
          <span
            className={
              session
                ? "size-2 rounded-full bg-success"
                : "size-2 rounded-full bg-warning"
            }
          />
          {session ? "BNB Chain" : "Not connected"}
          <span className="ml-auto rounded-sm border px-1.5 py-px text-faint">
            Test network
          </span>
        </div>
      }
    />
  )
  const wallet = session ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm">
          <span className="size-1.5 rounded-full bg-success" />
          <span className="sr-only">Your wallet</span>
          <span className="num hidden sm:inline">{short(session.owner)}</span>
          <WalletIcon className="sm:hidden" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="font-mono text-xs break-all">
          {session.owner}
        </DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={() => void navigator.clipboard.writeText(session.owner)}
        >
          <CopyIcon />
          Copy address
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={disabled || !!setup}
          onSelect={state.disconnect}
        >
          <LogOutIcon />
          Disconnect
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <Button size="sm" onClick={connect} disabled={disabled}>
      <WalletIcon />
      <span className="hidden sm:inline">Connect wallet</span>
      <span className="sm:hidden">Connect</span>
    </Button>
  )
  const header = (
    <DashboardHeader
      network={<NetworkMenu locked={disabled} />}
      wallet={wallet}
      breadcrumbs={
        <nav
          className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
          aria-label="Breadcrumb"
        >
          {selected && needsAgent && (
            <a
              href="#/agents"
              className="hidden min-w-0 items-center gap-2 sm:flex"
            >
              {agent} /
            </a>
          )}
          <span className="truncate">{PAGE_TITLES[page]}</span>
        </nav>
      }
    />
  )
  return (
    <Dashboard page={page} sidebar={sidebar} header={header}>
      <div className="flex flex-col gap-6">
        {(busy || message || tx) && (
          <div
            className="mt-5 rounded-lg border bg-muted p-3 text-sm"
            role="status"
          >
            {busy || message}{" "}
            {tx && (
              <a
                className="underline"
                target="_blank"
                rel="noreferrer"
                href={scan + "/tx/" + tx}
              >
                View transaction
              </a>
            )}
          </div>
        )}
        {setup && (
          <section className="surface mt-5 grid gap-3 p-5">
            <h2 className="font-semibold">Save your agent’s private setup</h2>
            <p className="font-mono text-sm break-all">
              {setup.vault ??
                "Pending confirmation. The skill will check the creation receipt."}
            </p>
            <p className="text-sm text-muted-foreground">
              This file contains the agent’s signing and viewing keys. Keep a
              secure backup and give it only to your agent. Set file permissions
              to 0600. The browser keeps the keys only until you leave.
            </p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => download(setup)}>
                <DownloadIcon />
                Download setup
              </Button>
              <Button
                disabled={disabled}
                variant="outline"
                onClick={() => setSetup(undefined)}
              >
                I saved the file
              </Button>
            </div>
          </section>
        )}
        {!session && page !== "developer" ? (
          <WalletIntro bnb connect={connect} busy={disabled} />
        ) : (
          <>
            <PageHeader
              title={
                page === "history" ? "Transaction history" : PAGE_TITLES[page]
              }
              className="pb-0 lg:pb-0"
              actions={
                session && page !== "vault" && page !== "developer" ? (
                  <RefreshButton
                    busy={disabled}
                    onClick={() => void run("refresh")}
                  />
                ) : undefined
              }
            />
            {page === "overview" && <Overview state={state} />}
            {page === "agents" && (
              <>
                <AgentList state={state} />
                <Section
                  title="Open an existing agent"
                  description="Use a BNB testnet vault address owned by your connected wallet."
                >
                  <div className="grid gap-3">
                    <label className="grid gap-2 text-sm">
                      Vault address
                      <Input
                        placeholder="0x…"
                        value={state.address}
                        onChange={(e) => state.setAddress(e.target.value)}
                      />
                    </label>
                    <Button
                      className="justify-self-start"
                      disabled={disabled || !state.address}
                      onClick={() => void run("open", state.address)}
                    >
                      Open vault
                    </Button>
                  </div>
                </Section>
              </>
            )}
            {page === "vault" && selected && (
              <Section
                title="This wallet already has an agent"
                description="BNB testnet supports one vault per wallet."
              >
                <a className="underline" href="#/agents">
                  Manage agent
                </a>
              </Section>
            )}
            {page === "vault" && !selected && (
              <>
                <Section
                  title="Agent profile"
                  description="On BNB testnet, names and avatars are saved in this browser."
                >
                  <div className="grid gap-5">
                    <label className="grid gap-2 text-sm font-medium">
                      Agent name
                      <Input
                        maxLength={40}
                        placeholder="Agent name"
                        value={state.label}
                        disabled={disabled}
                        onChange={(e) => state.setLabel(e.target.value)}
                      />
                    </label>
                    <AvatarPicker
                      value={state.avatar}
                      onChange={state.setAvatar}
                      disabled={disabled}
                    />
                  </div>
                </Section>
                <PaymentRules state={state} create />
              </>
            )}
            {needsAgent && !selected && (
              <>
                <FirstAgent bnb />
                <a
                  href="#/agents"
                  className="text-sm font-semibold text-signal"
                >
                  Open an existing agent
                </a>
              </>
            )}
            {selected && page === "funding" && <Funding state={state} />}
            {selected && page === "history" && <Activity state={state} />}
            {selected &&
              page === "guardrails" &&
              (state.editable ? (
                <PaymentRules state={state} />
              ) : (
                <Section
                  title="Unlock guardrails"
                  description="Use this agent’s setup file to read its encrypted limits. The keys stay in this tab."
                >
                  {setup?.vault === selected.address ? (
                    <Button
                      disabled={disabled}
                      onClick={() => void run("unlock")}
                    >
                      Unlock guardrails
                    </Button>
                  ) : (
                    <label className="grid gap-2 text-sm">
                      Private setup file
                      <Input
                        type="file"
                        accept=".json"
                        disabled={disabled}
                        onChange={(e) => {
                          const file = e.target.files?.[0]
                          e.target.value = ""
                          if (file) void run("unlock", undefined, file)
                        }}
                      />
                    </label>
                  )}
                </Section>
              ))}
            {page === "developer" && (
              <Section
                title="Connect your agent"
                description="Keep the private setup file secure. Only share it with the agent that will use this vault."
              >
                <div className="grid gap-4 text-sm">
                  <p>
                    Install the Linux x86-64 EVM skill. Give the agent its setup
                    file with owner-only permissions (0600). Your agent
                    generates proofs locally and Typhoon sponsors settlement on
                    BNB testnet.
                  </p>
                  <a
                    href="https://github.com/typhoonmixer/typhoon-agentic-wallet-evm/raw/refs/heads/cairo-parity/typhoon-agent-wallet-evm-linux-x64.tar.gz"
                    className="underline"
                    rel="noreferrer"
                    target="_blank"
                  >
                    Download the BNB testnet skill ↗
                  </a>
                  <div className="flex flex-wrap gap-3 text-xs">
                    {Object.entries({
                      Registry: registry,
                      Veil: deployment.pool,
                      WBNB: deployment.token1,
                    }).map(([name, address]) => (
                      <a
                        key={name}
                        href={scan + "/address/" + address}
                        target="_blank"
                        rel="noreferrer"
                        className="underline"
                      >
                        {name} ↗
                      </a>
                    ))}
                  </div>
                </div>
              </Section>
            )}
          </>
        )}
      </div>
    </Dashboard>
  )
}
