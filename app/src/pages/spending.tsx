// Real-world spending: each service the owner turned on, its wallet on Base and what is on it, and
// the owner's approvals the agent has not used yet. The cards and payments themselves are in the
// agent's Laso accounts, which a browser page can't open (Laso answers only its own site): the
// agent gives the owner a one-time link (docs/REAL_WORLD_PAYMENTS.md).
import * as React from "react"
import {
  ArrowLeftRightIcon,
  ClockIcon,
  CreditCardIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { CopyIconButton } from "@/components/typhoon/copy-button"
import { HumanStepNote, IdCheckCallout } from "@/components/typhoon/id-check-callout"
import { hasLasoPaymentHistory } from "@/lib/typhoon/id-check-storage"
import { RequireVault } from "@/components/typhoon/gate"
import { PageHeader, Section } from "@/components/typhoon/layout"
import { BRIDGE_STEP_NOTE, type FoundApproval, type ServiceInfo, serviceByKind } from "@/lib/typhoon/core/index.ts"
import { type WalletProgress, readFundProgress, timeAgo } from "@/lib/typhoon/fund-progress"
import { baseUsdcBalance } from "@/lib/typhoon/core/evm.ts"
import type { ServiceDraft } from "@/lib/typhoon/guardrails"
import { formatAmount } from "@/lib/typhoon/format"
import { useTyphoon } from "@/lib/typhoon/store"
import { formatUnits } from "@/lib/units"

type Balance = { state: "loading" } | { state: "done"; usdc: bigint } | { state: "failed" }

const dollars = (units: bigint) => `$${formatAmount(formatUnits(units, 6))}`

function useBaseUsdc(address: string | undefined, enabled: boolean): { balance: Balance; reload: () => void } {
  const [nonce, setNonce] = React.useState(0)
  const [read, setRead] = React.useState<{ key: string; balance: Balance }>()
  const key = `${address}:${nonce}`
  React.useEffect(() => {
    if (!address || !enabled) return
    let live = true
    baseUsdcBalance(address).then(
      (usdc) => live && setRead({ key, balance: { state: "done", usdc } }),
      () => live && setRead({ key, balance: { state: "failed" } })
    )
    return () => {
      live = false
    }
  }, [address, key, enabled])
  return {
    balance: read?.key === key ? read.balance : { state: "loading" },
    reload: () => setNonce((n) => n + 1),
  }
}

/** The approvals the agent can still see for one service, read with the viewing key. */
function useApprovals(vault: bigint | undefined, kind: number, ready: boolean) {
  const t = useTyphoon()
  const [approvals, setApprovals] = React.useState<{ list: FoundApproval[]; at: bigint } | undefined>()
  React.useEffect(() => {
    if (vault === undefined || !ready) return
    let live = true
    t.readPurchaseApprovals(vault, kind).then(
      (list) => live && setApprovals(list && { list, at: BigInt(Math.floor(Date.now() / 1000)) }),
      () => live && setApprovals(undefined)
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault, kind, ready])
  return approvals
}

type Progress = { state: "loading" } | { state: "done"; byWallet: Map<string, WalletProgress> }

/** Where each enabled service wallet's money is: bridging, available, paid to Laso. */
function useFundProgress(wallets: string[], enabled: boolean, nonce: number): Progress {
  const [read, setRead] = React.useState<{ key: string; progress: Progress }>()
  const list = wallets.join(",")
  const key = `${list}:${nonce}`
  React.useEffect(() => {
    if (!enabled || !list) return
    let live = true
    readFundProgress(list.split(",")).then(
      (byWallet) => live && setRead({ key, progress: { state: "done", byWallet } }),
      () => live && setRead({ key, progress: { state: "done", byWallet: new Map() } })
    )
    return () => {
      live = false
    }
  }, [list, key, enabled])
  return read?.key === key ? read.progress : { state: "loading" }
}

const shortHash = (h: string) => h.slice(0, 8) + "…" + h.slice(-6)

function BasescanTx({ hash, chain }: { hash: string; chain: "base" | "starknet" }) {
  const href = chain === "base" ? "https://basescan.org/tx/" + hash : "https://voyager.online/tx/" + hash
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
      translate="no"
    >
      {shortHash(hash)}
      <ExternalLinkIcon className="size-3" aria-hidden />
    </a>
  )
}

function TrackerRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 px-4 py-3 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{label}</dt>
      <dd className="flex min-w-0 flex-col gap-1.5 text-sm">{children}</dd>
    </div>
  )
}

/** Bridging to Base, available for Laso, and paid to Laso, for one service wallet. */
function FundTracker({
  info,
  progress,
  funds,
  available,
  address,
}: {
  info: ServiceInfo | undefined
  progress: Progress
  funds: WalletProgress | undefined
  available: bigint | undefined
  address: string
}) {
  const loading = progress.state === "loading"
  const bridging = funds?.bridging ?? []
  const paid = (funds?.paid ?? []).slice(0, 5)
  return (
    <dl className="divide-y rounded-lg border bg-muted/30">
      <TrackerRow label="Bridging to Base">
        {loading ? (
          <span className="text-muted-foreground">Checking…</span>
        ) : !funds || funds.bridgeUnread ? (
          <span className="text-muted-foreground">Couldn’t check right now. Refresh to try again.</span>
        ) : bridging.length === 0 ? (
          <span className="text-muted-foreground">Nothing on its way from Starknet.</span>
        ) : (
          bridging.map((b) => (
            <div key={b.hash} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium">{dollars(b.amount)}</span>
              <Badge variant="neutral">
                <ArrowLeftRightIcon data-icon="inline-start" />
                Bridging to Base
              </Badge>
              <span className="text-xs text-muted-foreground">
                {b.stage === "minting" ? "Confirmed by Circle, arriving on Base" : "Sent from Starknet"}
                {b.time !== undefined ? " · " + timeAgo(b.time) : ""}
              </span>
              <BasescanTx hash={b.hash} chain="starknet" />
            </div>
          ))
        )}
      </TrackerRow>
      <TrackerRow label="Available for Laso">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{available !== undefined ? dollars(available) : "-"}</span>
          <a
            href={"https://basescan.org/address/" + address + "#tokentxns"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
          >
            View on BaseScan
            <ExternalLinkIcon className="size-3" aria-hidden />
          </a>
        </div>
      </TrackerRow>
      <TrackerRow label="Paid to Laso">
        {loading ? (
          <span className="text-muted-foreground">Checking…</span>
        ) : paid.length === 0 ? (
          <span className="text-muted-foreground">
            {funds?.logsPartial ? "Recent payments couldn’t be read right now." : "No payments to Laso in the last 7 days."}
          </span>
        ) : (
          paid.map((t) => (
            <div key={t.hash + ":" + t.amount} className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-medium">{dollars(t.amount)}</span>
              <span className="text-xs text-muted-foreground">
                Paid to Laso{info ? " · " + info.fulfillmentLabel : ""}
                {t.time !== undefined ? " · " + timeAgo(t.time) : ""}
              </span>
              <BasescanTx hash={t.hash} chain="base" />
            </div>
          ))
        )}
      </TrackerRow>
    </dl>
  )
}

const MODE_TEXT = { ask: "Asks you every time", "auto-up-to": "On its own up to", auto: "Buys on its own" } as const

function ServiceCard({ sv, progress, onRefresh }: { sv: ServiceDraft; progress: Progress; onRefresh: () => void }) {
  const t = useTyphoon()
  const who = t.vaultLabel
  const info = serviceByKind(sv.kind)
  const address = t.serviceWallet(sv.kind)
  const mainnet = t.settings.chainId === "SN_MAIN"
  const { balance, reload } = useBaseUsdc(address, mainnet)
  const refresh = () => {
    reload()
    onRefresh()
  }
  const funds = address && progress.state === "done" ? progress.byWallet.get(address.toLowerCase()) : undefined
  const approvals = useApprovals(t.session.vault, sv.kind, address !== undefined)
  const waiting = (approvals?.list ?? []).filter((a) => !a.used && a.expiresAt >= approvals!.at)
  const max = sv.maxPerPurchase.trim().replace(/^\$/, "")
  const mode = sv.mode === "auto-up-to" ? `${MODE_TEXT[sv.mode]} $${sv.autoUpTo.trim().replace(/^\$/, "") || "?"}` : MODE_TEXT[sv.mode]
  return (
    <Section
      title={info?.name ?? `Service ${sv.kind}`}
      description={info?.description}
      actions={
        mainnet && address ? (
          <Button variant="ghost" size="sm" onClick={refresh} disabled={balance.state === "loading"}>
            <RefreshCwIcon data-icon="inline-start" />
            Refresh
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-4">
        {info?.needsIdCheck && (
          <IdCheckCallout
            kind={sv.kind}
            agentName={who}
            vaultAddress={t.session.vault}
            serviceWalletAddress={address}
            hasPaidToLaso={hasLasoPaymentHistory(funds?.paid)}
          />
        )}
        <HumanStepNote kind={sv.kind} />
        <dl className="grid gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Max per purchase</dt>
            <dd className="text-sm font-medium">{max ? `$${max}` : "Not set"}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">How it buys</dt>
            <dd className="text-sm font-medium">{mode}</dd>
          </div>
          <div className="flex flex-col gap-0.5">
            <dt className="text-xs text-muted-foreground">Available for Laso</dt>
            <dd className="text-sm font-medium">
              {!mainnet
                ? "Mainnet only"
                : !address
                  ? "-"
                  : balance.state === "done"
                    ? dollars(balance.usdc)
                    : balance.state === "failed"
                      ? "Couldn’t read"
                      : "…"}
            </dd>
          </div>
        </dl>
        {info && (
          <p className="flex items-start gap-1.5 text-[0.8125rem] text-muted-foreground">
            <ClockIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              <span className="font-medium text-foreground">Delivery:</span> {info.deliveryTime}
            </span>
          </p>
        )}
        {address && (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="min-w-0 truncate font-mono text-xs" translate="no">
              {address}
            </span>
            <CopyIconButton value={address} label="Copy address" />
            <Badge variant="neutral">Base</Badge>
            {mainnet && (
              <Button variant="link" size="sm" className="h-auto px-0" asChild>
                <a href={`https://basescan.org/address/${address}#tokentxns`} target="_blank" rel="noreferrer">
                  <ExternalLinkIcon data-icon="inline-start" />
                  Every payment
                </a>
              </Button>
            )}
          </div>
        )}
        {mainnet && address && (
          <FundTracker
            info={info}
            progress={progress}
            funds={funds}
            available={balance.state === "done" ? balance.usdc : undefined}
            address={address}
          />
        )}
        {approvals !== undefined && (
          <p className="text-[0.8125rem] text-muted-foreground">
            {waiting.length === 0
              ? `No approval waiting: ${who} asks you before each purchase that needs one.`
              : `${waiting.length} approval${waiting.length === 1 ? "" : "s"} ${who} hasn’t used yet, up to ${waiting.map((a) => dollars(a.maxUsdc)).join(", ")}.`}
          </p>
        )}
      </div>
    </Section>
  )
}

function Services() {
  const t = useTyphoon()
  const who = t.vaultLabel
  const services = t.session.draft.services ?? []
  const needsSignature = services.length > 0 && t.serviceWallet(services[0].kind) === undefined
  const mainnet = t.settings.chainId === "SN_MAIN"
  const wallets = services.map((sv) => t.serviceWallet(sv.kind)).filter((a): a is string => a !== undefined)
  const [nonce, setNonce] = React.useState(0)
  const progress = useFundProgress(wallets, mainnet, nonce)
  if (!services.length)
    return (
      <Section title="No services shown" description={t.session.draftSaved
        ? `${who} has no real-world services enabled. Choose a service and set its purchase limit to get started.`
        : "Check the saved rules in Guardrails to see which services are enabled."}>
        <Button variant="outline" size="sm" asChild className="self-start">
          <a href="#/guardrails?tab=real-world">
            <ShieldCheckIcon data-icon="inline-start" />
            Choose what it can buy
          </a>
        </Button>
      </Section>
    )
  return (
    <div className="flex flex-col gap-5">
      {needsSignature && (
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" onClick={() => void t.openServiceWallets()} disabled={t.busy.guardrails}>
            {t.busy.guardrails ? <Spinner data-icon="inline-start" /> : <WalletIcon data-icon="inline-start" />}
            {t.busy.guardrails ? "Waiting for your wallet…" : "Sign to show its wallets"}
          </Button>
          <span className="text-xs text-muted-foreground">One signature with your wallet. It’s free and sends nothing.</span>
        </div>
      )}
      {services.length > 0 && (
        <Alert>
          <ArrowLeftRightIcon />
          <AlertDescription>{BRIDGE_STEP_NOTE}</AlertDescription>
        </Alert>
      )}
      {services.map((sv) => (
        <ServiceCard key={sv.kind} sv={sv} progress={progress} onRefresh={() => setNonce((n) => n + 1)} />
      ))}
      <Section title="Cards and receipts" description={`Every card ${who} bought, its payments and refunds are in its Laso accounts, one per service.`}>
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            Ask {who}: <span className="font-medium">“Give me my Laso link.”</span> It sends you a link that
            opens the account once, for 15 minutes.
          </p>
          <p className="text-[0.8125rem] text-muted-foreground">
            Subscriptions, bank payments, Venmo and PayPal need you to verify your identity with Laso once
            for each: ask {who} for the verification link.
          </p>
        </div>
      </Section>
      <Alert>
        <CreditCardIcon />
        <AlertDescription>
          {who} moves USDC to a service’s wallet only for a purchase, and only what it needs. Anyone can
          see these wallets’ payments on Base, but nothing links them to you or to {who}’s private balance.
        </AlertDescription>
      </Alert>
    </div>
  )
}

export function SpendingPage() {
  const t = useTyphoon()
  return (
    <div className="flex flex-col">
      <PageHeader
        title="Real-world spending"
        description={`Review Laso services, wallets and purchase approvals for ${t.connected && t.session.vault !== undefined ? t.vaultLabel : "your agent"}.`}
        actions={t.connected && t.session.vault !== undefined && (
          <Button asChild variant="outline">
            <a href="#/guardrails?tab=real-world"><ShieldCheckIcon />Manage services</a>
          </Button>
        )}
      />
      <RequireVault>
        {t.session.draftDirty && (
          <Alert variant="warning" className="mb-4">
            <ShieldCheckIcon />
            <AlertDescription>Services below reflect unsaved edits. Your agent still follows its last saved rules.</AlertDescription>
          </Alert>
        )}
        <Services />
      </RequireVault>
    </div>
  )
}
