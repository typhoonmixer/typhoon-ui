import {
  ArrowDownIcon,
  CheckIcon,
  CircleCheckIcon,
  EyeOffIcon,
  LoaderCircleIcon,
  type LucideIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  WalletIcon,
} from "lucide-react"
import { Tabs as TabsPrimitive } from "radix-ui"
import * as React from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { CopyButton } from "@/components/typhoon/copy-button"
import { RequireVault } from "@/components/typhoon/gate"
import { PageHeader, Section, Steps } from "@/components/typhoon/layout"
import { RefreshButton } from "@/components/typhoon/refresh-button"
import { type FundingMethod, fundingHash, parseFundingMethod } from "@/lib/router"
import { feeTopUp, type FundStep } from "@/lib/typhoon/fund"
import { STRK_TOKEN } from "@/lib/typhoon/core/keys"
import { formatUnits, parseUnits } from "@/lib/units"
import { formatAmount, hex } from "@/lib/typhoon/format"
import { knownTokens } from "@/lib/typhoon/networks"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"
import { AgentSetupNotice } from "@/components/typhoon/agent-setup"
import { type Phases, ProgressSteps } from "@/components/typhoon/progress-steps"

/*
 * Two ways to add funds to an agent, both ending in its private balance:
 *   deposit  – public tokens from the owner's wallet, made private for the agent (fundVault);
 *   private  – funds already private (STRK20), sent straight to the agent from the wallet that
 *              holds them. Typhoon can't move those, so the page gives the agent's address. The
 *              pool refuses private transfers to an address it has no viewing key for; the agent
 *              registers it itself the first time it runs, and until then this shows that status.
 */

/** The four phases the owner sees while funds are added, and which steps belong to each. */
const DEPOSIT_PHASES: Phases = [
  ["Get ready", ["preparing", "wallet-keys"]],
  ["Send from your wallet", ["wallet-send", "sending", "settling-in"]],
  ["Make it private", ["wallet-sign", "proving"]],
  ["Ready to spend", ["finishing", "done"]],
]

/** BNB Chain testnet: the owner sends public test WBNB, and the agent makes it private on its next run. */
const BNB_DEPOSIT_PHASES: Phases = [
  ["Get ready", ["preparing", "wallet-keys"]],
  ["Send from your wallet", ["wallet-send", "sending", "settling-in"]],
  ["Ready for your agent", ["finishing", "done"]],
]

/** What each deposit step looks like to the owner. */
function depositText(s: FundStep, agent: string): string {
  switch (s.step) {
    case "preparing":
      return "Getting ready…"
    case "wallet-keys":
      return "Confirm in your wallet that it’s you…"
    case "wallet-send":
      return "Approve the transfer in your wallet…"
    case "wallet-fee":
      return `Approve the ${s.amount} fee in your wallet…`
    case "sending":
      return "Sending your tokens…"
    case "settling-in":
      return "Almost ready, a few seconds…"
    case "wallet-sign":
      return "Approve in your wallet to keep it private…"
    case "proving":
      return `Making the funds private for ${agent} (about a minute)…`
    case "finishing":
      return "Finishing…"
    case "done":
      return "Done."
  }
}

/** Whether the selected agent can receive private transfers: undefined when it couldn't be read. */
function useRegistration(): "on" | "off" | "mismatch" | undefined {
  const s = useTyphoon().session
  const key = s.poolPublicKey
  if (key === undefined) return undefined
  if (key === 0n) return "off"
  return s.info && key !== s.info.viewingPublicKey ? "mismatch" : "on"
}

/** The selected method, kept in the link (`#/funding?via=private`) so it can be shared and linked to. */
function useFundingMethod(): [FundingMethod, (method: FundingMethod) => void] {
  const [method, setMethod] = React.useState<FundingMethod>(() => parseFundingMethod(location.hash))
  React.useEffect(() => {
    const on = () => setMethod(parseFundingMethod(location.hash))
    window.addEventListener("hashchange", on)
    window.addEventListener("popstate", on)
    return () => {
      window.removeEventListener("hashchange", on)
      window.removeEventListener("popstate", on)
    }
  }, [])
  const set = (next: FundingMethod) => {
    setMethod(next)
    const hash = fundingHash(next)
    if (location.hash !== hash) history.replaceState(null, "", hash)
  }
  return [method, set]
}

const METHODS: { value: FundingMethod; icon: LucideIcon; title: string; body: (agent: string) => string }[] = [
  {
    value: "deposit",
    icon: WalletIcon,
    title: "Deposit from your wallet",
    body: (agent) => `Public tokens from your wallet become ${agent}’s private balance.`,
  },
  {
    value: "private",
    icon: EyeOffIcon,
    title: "Private transfer",
    body: (agent) => `Funds that are already private go straight to ${agent}.`,
  },
]

function MethodPicker({ agent }: { agent: string }) {
  return (
    <TabsPrimitive.List aria-label="Ways to add funds" className="grid grid-cols-1 gap-3 @xl/main:grid-cols-2">
      {METHODS.map(({ value, icon: Icon, title, body }) => (
        <TabsPrimitive.Trigger
          key={value}
          value={value}
          className={cn(
            "group surface relative flex items-start gap-3.5 p-4 text-left outline-none sm:px-5",
            "transition-[box-shadow,background-color] hover:bg-accent/50 data-[state=active]:hover:bg-card",
            "data-[state=active]:shadow-[0_0_0_1.5px_var(--signal),var(--shadow-panel)]",
            "focus-visible:ring-[3px] focus-visible:ring-ring/50"
          )}
        >
          <span
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border ring-inset",
              "transition-colors group-data-[state=active]:text-signal"
            )}
          >
            <Icon className="size-[1.125rem]" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="text-[0.9375rem] leading-6 font-semibold">
              {title}
            </span>
            <span className="text-[0.8125rem] leading-relaxed text-muted-foreground">
              {body(agent)}
            </span>
          </span>
          {/* A radio mark: the two cards are one choice. */}
          <span
            aria-hidden
            className={cn(
              "mt-1 flex size-[1.125rem] shrink-0 items-center justify-center rounded-full ring-[1.5px] ring-border ring-inset",
              "transition-colors group-data-[state=active]:bg-signal group-data-[state=active]:ring-signal"
            )}
          >
            <CheckIcon
              className="size-3 text-signal-foreground opacity-0 transition-opacity group-data-[state=active]:opacity-100"
              strokeWidth={3}
            />
          </span>
        </TabsPrimitive.Trigger>
      ))}
    </TabsPrimitive.List>
  )
}

/** The destination both ways share: the agent's private balance. */
function ToAgent({ children }: { children?: React.ReactNode }) {
  const t = useTyphoon()
  const name = t.vaultLabel
  return (
    <div className="flex flex-col gap-3 rounded-xl border px-4 py-3.5">
      <div className="flex items-center gap-3">
        <AgentAvatar index={t.session.vaultIndex ?? 0} avatar={t.session.vaults?.find((v) => v.index === t.session.vaultIndex)?.avatar} />
        <span className="flex min-w-0 flex-1 flex-col leading-tight">
          <span className="text-xs text-muted-foreground">To</span>
          <span className="text-sm font-medium text-pretty">{name}’s private balance</span>
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title="Hidden from others">
          <EyeOffIcon className="size-3.5" aria-hidden />
          <span className="hidden sm:inline">Hidden from others</span>
          <span className="sr-only sm:hidden">Hidden from others</span>
        </span>
      </div>
      {children}
    </div>
  )
}

function FlowArrow() {
  return (
    <div className="relative z-10 -my-3 flex justify-center" aria-hidden>
      <span className="flex size-8 items-center justify-center rounded-lg border bg-card text-muted-foreground shadow-xs">
        <ArrowDownIcon className="size-4" />
      </span>
    </div>
  )
}

/** Way 1: public tokens from the owner's wallet, made private for the agent. */
function DepositPanel({ busy }: { busy: boolean }) {
  const t = useTyphoon()
  const registration = useRegistration()
  const tokens = knownTokens(t.settings.chainId, t.settings.registry).filter((k) => k.kind !== "receipt")
  const [symbol, setSymbol] = React.useState(tokens[0]?.symbol ?? "")
  const [amount, setAmount] = React.useState("")
  const token = tokens.find((k) => k.symbol === symbol)
  // Only this agent's funding shows here; one running for another agent still blocks a second one.
  const funding = t.funding?.vault === t.session.vault ? t.funding : undefined
  const wbnb = isBnb(t.settings.chainId) && symbol === "WBNB"
  // Re-read after a transfer or a cancelled second approval following a successful wrap.
  const balanceKey = `${t.settings.chainId}:${t.session.owner}:${symbol}:${funding?.state ?? "idle"}`
  const [balance, setBalance] = React.useState<{ key: string; value?: string; wrappable: bigint }>()
  const current = balance?.key === balanceKey ? balance : undefined
  const have = current?.value
  const read = React.useRef(t)
  React.useEffect(() => {
    read.current = t
  })
  React.useEffect(() => {
    if (!token) return
    let request = 0
    const refresh = async () => {
      const id = ++request
      const [value, wrappable] = await Promise.all([
        read.current.walletBalance(token.address),
        wbnb ? read.current.wrappableBnb?.().catch(() => 0n) ?? 0n : 0n,
      ])
      if (id === request) setBalance({ key: balanceKey, value, wrappable })
    }
    void refresh()
    if (wbnb) window.addEventListener("focus", refresh)
    return () => {
      request++
      window.removeEventListener("focus", refresh)
    }
  }, [token, balanceKey, wbnb])
  if (!t.canFund)
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertDescription>Depositing from the app isn’t available on this network yet.</AlertDescription>
      </Alert>
    )
  if (tokens.length === 0)
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertDescription>There are no tokens to deposit on this network yet.</AlertDescription>
      </Alert>
    )
  const empty = amount.trim() === "" || Number(amount) === 0
  // The STRK that goes along for the agent's own fees when it holds too little (fund.ts feeTopUp),
  // shown before the owner approves. Unknown until the fee and the agent's balance are read.
  const strk = BigInt(STRK_TOKEN)
  const isStrk = token?.address === strk
  let added: bigint | undefined
  try {
    const input = wbnb ? amount.trim().replace(/^\./, "0.") : amount.trim()
    added = token && !empty ? parseUnits(input, isStrk ? 18 : (token.decimals ?? 18)) : undefined
  } catch {
    added = undefined
  }
  const heldStrk =
    registration === "off"
      ? 0n
      : t.session.balances !== undefined
        ? (t.session.balances.find((b) => b.token === strk)?.amount ?? 0n)
        : undefined
  const extraStrk =
    t.session.agentFee !== undefined && heldStrk !== undefined && added !== undefined
      ? feeTopUp(heldStrk + (isStrk ? added : 0n), t.session.agentFee)
      : undefined
  const strkText = (v: bigint) => formatAmount(formatUnits(v, 18))
  const totalStrk = isStrk && added !== undefined && extraStrk !== undefined ? added + extraStrk : undefined
  const held = wbnb && have !== undefined ? parseUnits(have, 18) : undefined
  const shortfall = held !== undefined && added !== undefined && added > held ? added - held : 0n
  const wrapBnb = shortfall <= (current?.wrappable ?? 0n) ? shortfall : 0n
  const over = wbnb
    ? shortfall > wrapBnb
    : have !== undefined &&
      amount.trim() !== "" &&
      Number(totalStrk !== undefined ? formatUnits(totalStrk, 18) : amount) > Number(have)
  const running = funding?.state === "running"
  return (
    <div className="surface flex flex-col gap-5 p-5 sm:p-6" data-testid="fund-card">
      <div className="flex flex-col">
        <div
          className={cn(
            "flex flex-col gap-1 rounded-xl border bg-muted/25 px-4 pt-3 pb-3.5 transition-[border-color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30",
            over && "border-destructive/60 focus-within:border-destructive focus-within:ring-destructive/20"
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <label htmlFor="fund-amount" className="font-medium">
              You send
            </label>
            {have !== undefined && (
              <span className="flex items-center gap-1.5">
                <span>
                  In your wallet: <span className="font-medium text-foreground">{wbnb ? `${have} WBNB` : formatAmount(have)}</span>
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-5 px-1.5 text-xs font-semibold text-foreground"
                  disabled={busy}
                  onClick={() => setAmount(have)}
                >
                  Max
                </Button>
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <input
              id="fund-amount"
              name="amount"
              className="heading min-w-0 flex-1 bg-transparent py-1 text-[2rem] leading-10 outline-none placeholder:text-faint disabled:opacity-60"
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              value={amount}
              disabled={busy}
              aria-invalid={over ? true : undefined}
              aria-describedby="fund-amount-hint"
              onChange={(e) => setAmount(e.target.value)}
            />
            <Select value={symbol} onValueChange={setSymbol} disabled={busy}>
              <SelectTrigger
                aria-label="Token"
                className="h-10 w-auto shrink-0 gap-2 rounded-full bg-card px-3.5 font-semibold shadow-xs dark:bg-white/[0.04]"
              >
                <SelectValue>{symbol}</SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                <SelectGroup>
                  {tokens.map((k) => (
                    <SelectItem key={k.symbol} value={k.symbol} textValue={k.symbol}>
                      <span className="font-medium">{k.symbol}</span>
                      {k.name && <span className="text-muted-foreground">{k.name}</span>}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>
        <FlowArrow />
        <ToAgent />
      </div>
      <p id="fund-amount-hint" className={cn("-mt-2 text-[0.8125rem] text-destructive", !over && "sr-only")}>
        {over && have !== undefined ? `You have only ${wbnb ? have : formatAmount(have)}\u00a0${symbol}.` : `Enter how much ${symbol} to send.`}
      </p>
      {wbnb && have === undefined && current && (
        <p role="status" className="text-sm text-destructive">Couldn’t read your WBNB balance. Refresh the page to try again.</p>
      )}
      {wrapBnb > 0n && (
        <p role="status" className="text-sm text-muted-foreground">
          Your wallet will ask you to wrap {formatUnits(wrapBnb, 18)} test BNB first, then send {amount.trim()} WBNB.
        </p>
      )}
      {extraStrk !== undefined && extraStrk > 0n && (
        <Alert data-testid="fee-top-up">
          <WalletIcon />
          <AlertDescription>
            {t.vaultLabel} has too little STRK to pay its own fees, so {strkText(extraStrk)}&nbsp;STRK more goes with this deposit
            {totalStrk !== undefined
              ? `: ${strkText(totalStrk)}\u00a0STRK leaves your wallet in total.`
              : `, besides your ${amount.trim()}\u00a0${symbol}.`}{" "}
            It stays in {t.vaultLabel}’s balance and pays Typhoon’s {strkText(t.session.agentFee!)}&nbsp;STRK fee for this deposit and its next few moves.
          </AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2.5">
        <Button
          size="lg"
          className="h-11 w-full text-[0.9375rem]"
          disabled={busy || !token || empty || over || (wbnb && (have === undefined || added === undefined))}
          onClick={() => token && void t.fundAgent(token.address, amount, wrapBnb)}
        >
          {running && <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" data-icon="inline-start" />}
          {running
            ? "Adding funds…"
            : empty
              ? "Enter an amount"
              : wrapBnb > 0n
                ? `Wrap BNB and add ${amount.trim()} WBNB`
                : totalStrk !== undefined && extraStrk
                  ? `Add ${amount.trim()} ${symbol} (+${strkText(extraStrk)} for fees)`
                  : `Add ${amount.trim()} ${symbol}`}
        </Button>
        <p className="flex items-start justify-center gap-2 text-center text-[0.8125rem] text-muted-foreground">
          <WalletIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {isBnb(t.settings.chainId)
            ? `Your wallet asks you to approve once or twice, paid in test BNB. ${t.vaultLabel} makes the funds private on its next run; until then they’re public.` +
              (t.session.vaults?.find((v) => v.index === t.session.vaultIndex)?.linked === false
                ? ` This deposit is a public transfer from your wallet to ${t.vaultLabel}’s account, so it shows that your wallet funded it. To keep ${t.vaultLabel} unlinked from you, send test WBNB to its account from a wallet that isn’t tied to you.`
                : "")
            : "Your wallet asks you to approve once or twice. Each time you add funds, Typhoon takes its 9.5 STRK fee from your agent’s balance; when your agent is low on STRK for its fees, the STRK added for them is shown above before you approve."}
        </p>
        {registration === "off" && (
          <p className="text-center text-[0.8125rem] text-muted-foreground">
            Your first deposit also finishes {t.vaultLabel}’s setup.
          </p>
        )}
      </div>
      {funding && (
        <div role="status" aria-live="polite" data-testid="fund-progress">
          {funding.state === "running" ? (
            <ProgressSteps step={funding.step} phases={isBnb(t.settings.chainId) ? BNB_DEPOSIT_PHASES : DEPOSIT_PHASES} text={depositText(funding.step, funding.agent)} />
          ) : funding.state === "done" ? (
            <Alert variant="success">
              <CircleCheckIcon />
              <AlertDescription>
                Done, {funding.amount}&nbsp;{funding.symbol} added.{" "}
                {isBnb(t.settings.chainId) ? `${funding.agent} makes it private on its next run.` : `${funding.agent} can use it now.`}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertDescription>{funding.message}</AlertDescription>
            </Alert>
          )}
        </div>
      )}
    </div>
  )
}

/** Way 2: private (STRK20) funds sent straight to the agent from the wallet that holds them. */
function PrivatePanel() {
  const t = useTyphoon()
  const s = t.session
  const name = t.vaultLabel
  const registration = useRegistration()
  const [checking, setChecking] = React.useState(false)
  const recheck = async () => {
    setChecking(true)
    try {
      await t.refresh()
    } finally {
      setChecking(false)
    }
  }

  if (registration === undefined)
    return (
      <div className="surface flex flex-col items-start gap-4 p-5 sm:p-6">
        <p className="text-sm text-muted-foreground">
          We couldn’t check whether {name} can receive private transfers. Refresh to try again.
        </p>
        <RefreshButton busy={checking} onClick={() => void recheck()} />
      </div>
    )

  if (registration === "off")
    return (
      <div className="flex flex-col gap-4">
        <AgentSetupNotice />
        <p className="px-1 text-sm text-muted-foreground">{name}’s address for private transfers appears here once its private payments are on.</p>
      </div>
    )

  const address = hex(s.vault!)
  return (
    <div className="surface flex flex-col gap-5 p-5 sm:p-6">
      <div className="flex flex-col">
        <div className="flex items-center gap-3 rounded-xl border bg-muted/25 px-4 py-3.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border ring-inset">
            <EyeOffIcon className="size-4" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="text-xs text-muted-foreground">From</span>
            <span className="text-sm font-medium">Your private funds, in the wallet that holds them</span>
          </span>
        </div>
        <FlowArrow />
        <ToAgent>
          <div className="flex flex-col gap-1.5 border-t pt-3">
            <span id="agent-address-label" className="text-xs text-muted-foreground">
              {name}’s address
            </span>
            <code
              aria-labelledby="agent-address-label"
              className="rounded-md bg-muted/40 px-2.5 py-2 font-mono text-[0.8125rem] leading-6 break-all select-all"
              translate="no"
            >
              {address}
            </code>
          </div>
        </ToAgent>
      </div>
      <div className="flex flex-col gap-2.5">
        <CopyButton value={address} label="Copy address" variant="default" size="lg" className="h-11 w-full text-[0.9375rem]" />
        <p className="text-center text-[0.8125rem] text-muted-foreground">
          In that wallet, make a private transfer to this address.
        </p>
      </div>
      <p className="flex items-start gap-2 border-t pt-4 text-[0.8125rem] text-muted-foreground">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
        Only {name} can spend what you send, within the guardrails you set. Send from a wallet that makes private
        ({isBnb(t.settings.chainId) ? "Veil" : "STRK20"}) transfers; a public transfer to this address doesn’t reach its private balance.
      </p>
    </div>
  )
}

const DEPOSIT_NEXT: [string, string][] = [
  ["You approve in your wallet", "Two or three quick confirmations."],
  ["Your funds are made private", "Takes about a minute. Nobody else can see the balance."],
  ["Ready to spend", "Only within the guardrails you set."],
]

function WhatHappens({ method }: { method: FundingMethod }) {
  const t = useTyphoon()
  const name = t.vaultLabel
  const on = useRegistration() === "on"
  const items: [string, string][] =
    method === "deposit"
      ? DEPOSIT_NEXT
      : [
          ["Copy the address", on ? `${name}’s address is ready to copy.` : `Shown once ${name}’s setup is finished.`],
          ["Send a private transfer", `From the wallet that holds your private funds, to ${name}’s address.`],
          ["Ready to spend", "As soon as the transfer goes through, only within the guardrails you set."],
        ]
  return (
    <Section
      title="What happens next"
      description={
        method === "deposit" ? "Usually done in 1 to 2\u00a0minutes." : "No deposit needed: your funds stay private the whole way."
      }
    >
      <Steps items={items.map(([title, body]) => ({ title, body }))} />
    </Section>
  )
}

function Funding() {
  const t = useTyphoon()
  const [method, setMethod] = useFundingMethod()
  const registration = useRegistration()
  // One operation at a time, whichever agent it's for.
  const busy = t.funding?.state === "running"
  const elsewhere = t.funding?.state === "running" && t.funding.vault !== t.session.vault ? t.funding : undefined
  // Registered under another key: notes sent now may be unreadable to the agent. Fund nothing.
  if (registration === "mismatch") return <AgentSetupNotice />
  return (
    <TabsPrimitive.Root
      value={method}
      onValueChange={(v) => setMethod(v as FundingMethod)}
      className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <MethodPicker agent={t.vaultLabel} />
        {elsewhere && (
          <Alert>
            <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" />
            <AlertDescription>Still working on {elsewhere.agent}. You can add funds here once it’s done.</AlertDescription>
          </Alert>
        )}
        <TabsPrimitive.Content
          value="deposit"
          className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
        >
          <DepositPanel busy={busy} />
        </TabsPrimitive.Content>
        <TabsPrimitive.Content
          value="private"
          className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
        >
          <PrivatePanel />
        </TabsPrimitive.Content>
      </div>
      <WhatHappens method={method} />
    </TabsPrimitive.Root>
  )
}

export function FundingPage() {
  const t = useTyphoon()
  const named = t.connected && t.session.vault !== undefined
  return (
    <div className="flex flex-col">
      <PageHeader
        title={named ? `Add funds to ${t.vaultLabel}` : "Add funds to an agent"}
        description="Each agent spends only from its own private balance, never from your wallet."
      />
      <RequireVault skeleton="funding">
        <Funding />
      </RequireVault>
    </div>
  )
}
