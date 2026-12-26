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
import { type FundStep } from "@/lib/typhoon/fund"
import { parseUnits } from "@/lib/units"
import { formatAmount, hex } from "@/lib/typhoon/format"
import { type KnownToken, knownTokens } from "@/lib/typhoon/networks"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"
import { AgentSetupNotice } from "@/components/typhoon/agent-setup"
import { type Phases, ProgressSteps } from "@/components/typhoon/progress-steps"

/*
 * Only registered agents receive funds. On both networks the owner's wallet deposits into its own
 * private balance, then sends the amount privately to the agent. The first time for an agent these are
 * two steps, the second taken whenever the owner likes, because together they would show whose agent it
 * is. On Starknet the wallet does both (lib/typhoon/fund.ts); on BNB they are a Veil deposit and private
 * transfer the browser proves (bnb/fund.ts).
 */

const DEPOSIT_PHASES: Phases = [
  ["Get ready", ["preparing", "settling-in"]],
  ["Approve in wallet", ["wallet-send", "wallet-sign"]],
  ["Confirm", ["sending", "finishing", "done"]],
]

/** A wallet that can't deposit privately: one ordinary transfer, then made private for the agent. */
const PUBLIC_DEPOSIT_PHASES: Phases = [
  ["Get ready", ["preparing"]],
  ["Approve in wallet", ["wallet-send", "wallet-sign"]],
  ["Make it private", ["sending", "settling-in", "proving"]],
  ["Confirm", ["finishing", "done"]],
]

const BNB_DEPOSIT_PHASES: Phases = [
  ["Get ready", ["preparing"]],
  ["Approve in wallet", ["wallet-send", "wallet-sign"]],
  ["Make it private", ["proving"]],
  ["Confirm", ["finishing", "done"]],
]

/** What each deposit step looks like to the owner. */
function depositText(s: FundStep, agent: string, symbol: string, bnb = false, publicly = false): string {
  if (bnb)
    switch (s.step) {
      case "wallet-send":
        return `Approve the ${symbol} in your wallet…`
      case "wallet-sign":
        return "Sign in your wallet to keep it private…"
      case "proving":
        return "Making it private. Keep the small Typhoon window open (usually under a minute)…"
      case "finishing":
        return "Confirming on BNB Chain…"
    }
  switch (s.step) {
    case "preparing":
      return "Getting ready…"
    case "wallet-keys":
      return "Confirm in your wallet that it’s you…"
    case "wallet-send":
      if (publicly)
        return s.topUp
          ? `Approve the deposit in your wallet. It includes ${s.topUp} for ${agent}’s fees…`
          : "Approve the deposit in your wallet…"
      return s.alone
        ? "Approve the deposit into your own private balance in your wallet…"
        : "Approve the STRK20 deposit and private transfer in your wallet…"
    case "wallet-fee":
      return `Approve the ${s.amount} fee in your wallet…`
    case "sending":
      return "Confirming your deposit…"
    case "settling-in":
      return "Almost ready, a few seconds…"
    case "wallet-sign":
      return `Approve the private transfer to ${agent} in your wallet…`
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
  const { session: s, settings } = useTyphoon()
  const key = s.poolPublicKey
  if (key === undefined || !s.info || !settings.pool || BigInt(settings.pool) !== s.info.pool) return undefined
  if (key === 0n) return "off"
  if (!s.info.viewingPublicKey) return undefined
  return key !== s.info.viewingPublicKey ? "mismatch" : "on"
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
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground" title="Private transfer">
          <EyeOffIcon className="size-3.5" aria-hidden />
          <span className="hidden sm:inline">Private transfer</span>
          <span className="sr-only sm:hidden">Private transfer</span>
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
  const tokens = knownTokens(t.settings.chainId, t.settings.registry).filter((k) => k.kind !== "receipt")
  /** What an earlier deposit left in the owner's private balance for this agent: it's sent next. */
  const waitingOf = (k: KnownToken | undefined) => k && t.heldDeposit?.(k.address)
  const [symbol, setSymbol] = React.useState(() => (tokens.find((k) => waitingOf(k)) ?? tokens[0])?.symbol ?? "")
  const token = tokens.find((k) => k.symbol === symbol)
  const waiting = waitingOf(token)
  const [amount, setAmount] = React.useState(waiting ?? "")
  // Only this agent's funding shows here; one running for another agent still blocks a second one.
  const funding = t.funding?.vault === t.session.vault ? t.funding : undefined
  const balanceKey = `${t.settings.chainId}:${t.session.owner}:${symbol}:${funding?.state ?? "idle"}`
  const [balance, setBalance] = React.useState<{ key: string; value?: string }>()
  const current = balance?.key === balanceKey ? balance : undefined
  const have = waiting ?? current?.value
  const read = React.useRef(t)
  React.useEffect(() => {
    read.current = t
  })
  React.useEffect(() => {
    if (!token) return
    let stale = false
    void read.current.walletBalance?.(token.address).then((value) => {
      if (!stale) setBalance({ key: balanceKey, value })
    })
    return () => { stale = true }
  }, [token, balanceKey])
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
  let over = false
  if (token && have !== undefined && !empty) {
    try {
      const decimals = token.decimals ?? 18
      over = parseUnits(amount.trim(), decimals) > parseUnits(have, decimals)
    } catch {
      // The submit handler reports invalid input.
    }
  }
  const running = funding?.state === "running"
  const bnb = isBnb(t.settings.chainId)
  const name = t.vaultLabel
  // Every test token but WBNB, which is wrapped from the wallet's own test BNB, is free once a day.
  const free = bnb && token && token.symbol !== "WBNB" && !waiting ? t.takeTestTokens : undefined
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
                  {waiting ? "In your private balance" : "In your wallet"}:{" "}
                  <span className="font-medium text-foreground">{formatAmount(have)}</span>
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
            <Select
              value={symbol}
              onValueChange={(next) => {
                setSymbol(next)
                const held = waitingOf(tokens.find((k) => k.symbol === next))
                if (held) setAmount(held)
              }}
              disabled={busy}
            >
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
        {over && have !== undefined ? `You have only ${formatAmount(have)}\u00a0${symbol}.` : `Enter how much ${symbol} to send.`}
      </p>
      <div className="flex flex-col gap-2.5">
        <Button
          size="lg"
          className="h-11 w-full text-[0.9375rem]"
          disabled={busy || !token || empty || over}
          onClick={() => token && void t.fundAgent?.(token.address, amount)}
        >
          {running && <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" data-icon="inline-start" />}
          {running
            ? "Adding funds…"
            : empty
              ? "Enter an amount"
              : waiting
                ? `Send ${amount.trim()} ${symbol} to ${name}`
                : `Add ${amount.trim()} ${symbol}`}
        </Button>
        {waiting && token && (
          <Button
            variant="ghost"
            className="w-full text-muted-foreground"
            disabled={busy}
            onClick={() => {
              t.keepDeposit?.(token.address)
              setAmount("")
            }}
          >
            {bnb ? "Keep it for another agent" : "Keep it in my wallet’s private balance"}
          </Button>
        )}
        <p className="flex items-start justify-center gap-2 text-center text-[0.8125rem] text-muted-foreground">
          <WalletIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
          {waiting
            ? `Your deposit is in your own private balance. Send it now, or come back later: the more time passes, the harder it is to connect your wallet with ${name}.`
            : bnb
              ? `Your ${symbol} goes into your own private balance, then privately to ${name}. The first time, you send it as a second step, so nothing connects your wallet with ${name}. Your wallet and the deposit amount are public. Typhoon pays the network fee for the private steps.`
              : `Your tokens go into your wallet’s own private balance, then privately to ${name}. The first time, you approve the two separately, so nothing connects your wallet with ${name}. Your wallet and the deposit amount are public. Check your wallet’s fees before approving.`}
        </p>
      </div>
      {free && token && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed px-4 py-3">
          <p className="text-[0.8125rem] text-muted-foreground">
            Need test {symbol}? Your wallet can get some free once a day.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy || t.busy.fund}
            onClick={() =>
              void free(token.address)
                .then(() => t.walletBalance?.(token.address))
                .then((value) => setBalance({ key: balanceKey, value }))
            }
          >
            {t.busy.fund && !busy && <LoaderCircleIcon className="animate-spin motion-reduce:animate-none" data-icon="inline-start" />}
            Get test {symbol}
          </Button>
        </div>
      )}
      {funding && (
        <div role="status" aria-live="polite" data-testid="fund-progress">
          {funding.state === "running" ? (
            <ProgressSteps step={funding.step} phases={bnb ? BNB_DEPOSIT_PHASES : funding.publicly ? PUBLIC_DEPOSIT_PHASES : DEPOSIT_PHASES} text={depositText(funding.step, funding.agent, symbol, bnb, funding.publicly)} />
          ) : funding.state === "done" ? (
            <Alert variant="success">
              <CircleCheckIcon />
              <AlertDescription>
                Done, {funding.amount}&nbsp;{funding.symbol} added.{" "}
                {funding.agent} can use it now.
              </AlertDescription>
            </Alert>
          ) : (
            <Alert variant="destructive">
              <TriangleAlertIcon />
              <AlertDescription>
                {funding.message}
                {funding.canGoPublic && token && (
                  <>
                    {" "}
                    You can still deposit, but anyone will be able to see that your wallet funded {funding.agent}, and
                    that can’t be undone. What {funding.agent} does afterwards stays private. If {funding.agent} is low
                    on STRK for its fees, your wallet adds some.
                    <Button
                      variant="outline"
                      className="mt-3 w-full text-foreground"
                      disabled={busy || empty || over}
                      onClick={() => void t.fundAgent?.(token.address, amount, true)}
                    >
                      Deposit {amount.trim()} {symbol} publicly
                    </Button>
                  </>
                )}
              </AlertDescription>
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
          We couldn’t verify {name}’s pool registration. Check the connected wallet and try again.
        </p>
        {isBnb(t.settings.chainId) && !s.info?.viewingPublicKey ? (
          <Button disabled={t.busy.details} onClick={() => void t.loadAgent()}>Verify agent</Button>
        ) : <RefreshButton busy={checking} onClick={() => void recheck()} />}
      </div>
    )

  if (registration === "off")
    return (
      <div className="flex flex-col gap-4">
        <AgentSetupNotice />
        <p className="px-1 text-sm text-muted-foreground">{name}’s address for private transfers appears here once its private payments are on.</p>
      </div>
    )

  if (registration === "mismatch") return <AgentSetupNotice />
  const address = isBnb(t.settings.chainId) ? "0x" + s.vault!.toString(16).padStart(40, "0") : hex(s.vault!)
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
  ["You approve in your wallet", "Your tokens go into your wallet’s own private balance."],
  ["They go to the agent privately", "The first time, that’s a second approval, now or later, so nothing connects your wallet with the agent."],
  ["Ready to spend", "Only within the guardrails you set."],
]

const BNB_DEPOSIT_NEXT: [string, string][] = [
  ["You approve in your wallet", "The tokens, then a signature for each private step."],
  ["Your funds are made private", "Your browser makes the proof in a small window, and they wait in your own private balance."],
  ["They go to the agent privately", "The first time, you send them as a second step, now or later, so nothing connects your wallet with the agent."],
  ["Ready to spend", "Only within the guardrails you set."],
]

function WhatHappens({ method }: { method: FundingMethod }) {
  const t = useTyphoon()
  const name = t.vaultLabel
  const on = useRegistration() === "on"
  const bnb = isBnb(t.settings.chainId)
  const items: [string, string][] =
    method === "deposit"
      ? bnb ? BNB_DEPOSIT_NEXT : DEPOSIT_NEXT
      : [
          ["Copy the address", on ? `${name}’s address is ready to copy.` : `Shown once ${name}’s setup is finished.`],
          ["Send a private transfer", `From the wallet that holds your private funds, to ${name}’s address.`],
          ["Ready to spend", "As soon as the transfer goes through, only within the guardrails you set."],
        ]
  return (
    <Section
      title="What happens next"
      description={
        method === "deposit"
          ? bnb ? "Works with any BNB Chain wallet, like MetaMask." : "Requires a wallet with STRK20 support."
          : "No deposit needed: your funds stay private the whole way."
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
  // Legacy deposit links must pass the same registration and network checks.
  if (registration !== "on")
    return (
      <div className="grid items-start gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <PrivatePanel />
        </div>
      </div>
    )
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
          <DepositPanel key={String(t.session.vault)} busy={busy} />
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
