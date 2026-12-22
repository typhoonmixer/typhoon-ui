// The owner's approval of one real-world purchase (#/approve?r=…), or of one buy its trading rules
// held back (#/approve?t=…): the agent sends the link, the owner reads what it buys and taps Approve. The app signs with the agent's owner key (derived from
// the connect signature, so no wallet popup) and saves the approval through the paymaster; the
// agent sees it on-chain and buys (lib/typhoon/core/approvals.ts).
import * as React from "react"
import { CandlestickChartIcon, CheckIcon, ExternalLinkIcon, ShoppingBagIcon, TriangleAlertIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ConnectEmpty, LockedEmpty, PageSkeleton, UnsupportedNetwork } from "@/components/typhoon/gate"
import { Ledger, PageHeader, Panel } from "@/components/typhoon/layout"
import { StatusAlert } from "@/components/typhoon/status-alert"
import {
  type ApprovalRequest,
  type TradeApprovalRequest,
  parseApprovalHash,
  parseTradeApprovalHash,
  serviceByKind,
} from "@/lib/typhoon/core/index.ts"
import { formatAmount } from "@/lib/typhoon/format"
import { useTyphoon } from "@/lib/typhoon/store"
import { formatUnits } from "@/lib/units"

function useRequest(): { request?: ApprovalRequest; trade?: TradeApprovalRequest; error?: string } {
  const [hash, setHash] = React.useState(() => location.hash)
  React.useEffect(() => {
    const on = () => setHash(location.hash)
    window.addEventListener("hashchange", on)
    return () => window.removeEventListener("hashchange", on)
  }, [])
  return React.useMemo(() => {
    try {
      const trade = parseTradeApprovalHash(hash)
      if (trade) return { trade }
      const request = parseApprovalHash(hash)
      return request ? { request } : { error: "This page opens from the link your agent sends you." }
    } catch (e) {
      return { error: `This approval link doesn’t work: ${e instanceof Error ? e.message : String(e)}. Ask your agent for a new one.` }
    }
  }, [hash])
}

/** A product page's path, shortened for the screen (the whole link opens). */
function shortPath(link: string): string {
  const u = new URL(link)
  const path = `${u.pathname}${u.search}`.replace(/\/$/, "")
  return path.length > 48 ? `${path.slice(0, 47)}…` : path
}

/** An address with its lines kept and spaces tidied, to compare two of them. */
const tidyAddress = (a: string) =>
  a.trim().split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n")

/** The product's photo, from its page at the shop; it opens the page. Hidden if it fails to load. */
function ProductPhoto({ image, link }: { image: string; link: string }) {
  const [failed, setFailed] = React.useState(false)
  if (failed) return null
  return (
    <a
      href={link}
      target="_blank"
      rel="noopener noreferrer nofollow"
      className="flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-white p-1.5 sm:size-28"
    >
      <img
        src={image}
        alt="The product, as its page at the shop shows it"
        referrerPolicy="no-referrer"
        className="max-h-full max-w-full object-contain"
        onError={() => setFailed(true)}
      />
    </a>
  )
}

function Request({ request }: { request: ApprovalRequest }) {
  const t = useTyphoon()
  const [done, setDone] = React.useState(false)
  const entry = t.session.vaults?.find((v) => v.address === request.vault)
  const i = request.intent
  const info = serviceByKind(i.kind)
  if (!entry)
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertDescription>
          This purchase is for an agent this wallet doesn’t own. Connect the wallet you created the agent with.
        </AlertDescription>
      </Alert>
    )
  const who = entry.label
  // What the selected agent's guardrails say about this service (known only for the one shown).
  const shown = t.session.vault === request.vault && t.session.draftSaved
  const sv = shown ? (t.session.draft.services ?? []).find((s) => s.kind === i.kind) : undefined
  const amount = `$${formatAmount(formatUnits(i.maxUsdc, 6))}`
  // The address the agent will give the shop, against the one saved in the guardrails (known
  // only for the agent shown).
  const saved = shown ? tidyAddress(t.session.draft.deliveryAddress ?? "") : undefined
  const shipMatches = i.ship !== undefined && saved !== undefined && saved !== "" && tidyAddress(i.ship) === saved
  const shipDiffers = i.ship !== undefined && saved !== undefined && !shipMatches
  const approve = async () => {
    if (await t.approvePurchase(request)) setDone(true)
  }
  return (
    <Panel className="flex max-w-2xl flex-col gap-5 p-5 sm:p-7">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-4">
          {i.image && i.link && <ProductPhoto image={i.image} link={i.link} />}
          <div className="flex min-w-0 flex-col gap-1">
            <p className="text-sm text-muted-foreground">{who} asks to buy</p>
            <h2 className="heading text-xl leading-7 break-words">{i.what}</h2>
          </div>
        </div>
        <Badge variant="neutral">
          <ShoppingBagIcon />
          {info?.name ?? "Unknown service"}
        </Badge>
      </div>
      <Ledger
        rows={[
          ...(i.where ? [["Where", <span className="break-words">{i.where}</span>] as [React.ReactNode, React.ReactNode]] : []),
          ...(i.link
            ? [
                [
                  "Link",
                  <a href={i.link} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex max-w-full items-center gap-1.5 font-medium text-foreground underline underline-offset-4 break-all">
                    {new URL(i.link).hostname.replace(/^www\./, "")}
                    <span className="font-normal text-muted-foreground">{shortPath(i.link)}</span>
                    <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden />
                  </a>,
                ] as [React.ReactNode, React.ReactNode],
              ]
            : []),
          ...(i.ship !== undefined || i.digital
            ? [
                [
                  "Deliver to",
                  i.digital ? (
                    <span className="text-muted-foreground">Nothing is shipped (digital purchase)</span>
                  ) : (
                    <span className="inline-flex items-start gap-1.5 text-right whitespace-pre-line break-words">
                      {i.ship}
                      {shipMatches && <CheckIcon className="mt-1 size-3.5 shrink-0 text-success" aria-label="Your saved delivery address" />}
                    </span>
                  ),
                ] as [React.ReactNode, React.ReactNode],
              ]
            : []),
          ["Up to", <span className="font-medium">{amount} <span className="font-normal text-muted-foreground">in USDC, fees included</span></span>],
          ...(i.note ? [["Why", <span className="break-words">{i.note}</span>] as [React.ReactNode, React.ReactNode]] : []),
          ["Order", <span className="font-mono text-xs" translate="no">{i.order}</span>],
        ]}
      />
      {shipDiffers && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {saved
              ? `This isn’t the delivery address saved in ${who}’s guardrails (${saved.replace(/\n/g, ", ")}). Don’t approve unless you want it shipped here.`
              : `${who}’s guardrails have no delivery address saved. Don’t approve unless this address is right.`}
          </AlertDescription>
        </Alert>
      )}
      {shown && !sv && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>
            {info?.name ?? "This service"} is off in {who}’s guardrails, so it can’t make this purchase even if you approve it.
          </AlertDescription>
        </Alert>
      )}
      {!info && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>Typhoon doesn’t know this service. Don’t approve it unless you’re sure.</AlertDescription>
        </Alert>
      )}
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        Approving lets {who} pay up to {amount} once, within the next hour, through its {info?.name ?? "service"} wallet.
        Your browser signs it with {who}’s key: nothing to confirm in your wallet, and nothing is paid until {who} buys.
      </p>
      <StatusAlert status={t.status.approve} />
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => void approve()} disabled={t.busy.approve || done || !info}>
          {t.busy.approve ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
          {done ? "Approved" : t.busy.approve ? "Approving…" : `Approve ${amount}`}
        </Button>
        <Button variant="outline" asChild>
          <a href="#/overview">{done ? "Done" : "Don’t approve"}</a>
        </Button>
      </div>
    </Panel>
  )
}

/** Why the trading rules held the buy back, in plain words. */
const WHY: Record<string, string> = {
  TY_APPROVAL_REQUIRED: "You asked it to check with you before buying (or above the amount it buys on its own).",
  TY_DAILY_LOSS_CAP: "It reached today’s loss limit, so it asks you before buying more today.",
  TY_LOSS_STREAK_PAUSE: "It is pausing after several losing sales in a row.",
  TY_REENTRY_COOLDOWN: "It sold this token at a loss a short while ago.",
}

function TradeRequest({ request }: { request: TradeApprovalRequest }) {
  const t = useTyphoon()
  const [done, setDone] = React.useState(false)
  const entry = t.session.vaults?.find((v) => v.address === request.vault)
  if (!entry)
    return (
      <Alert variant="warning">
        <TriangleAlertIcon />
        <AlertDescription>
          This buy is for an agent this wallet doesn’t own. Connect the wallet you created the agent with.
        </AlertDescription>
      </Alert>
    )
  const who = entry.label
  const token = `0x${request.token.toString(16)}`
  const name = t.tokenName(token)
  const amount = `$${formatAmount(formatUnits(request.maxUsdc, 6))}`
  // What the selected agent's saved rules say about this token (known only for the one shown).
  const shown = t.session.vault === request.vault && t.session.draftSaved
  const tr = shown ? t.session.draft.trading : undefined
  const listed = tr?.tokens.some((a) => {
    try {
      return BigInt(a.trim()) === request.token
    } catch {
      return false
    }
  })
  const offList = tr !== undefined && (tr.list === "allow" ? !listed : listed)
  const approve = async () => {
    if (await t.approveTrade(request)) setDone(true)
  }
  return (
    <Panel className="flex max-w-2xl flex-col gap-5 p-5 sm:p-7">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm text-muted-foreground">{who} asks to buy</p>
          <h2 className="heading text-xl leading-7 break-words">{name}</h2>
        </div>
        <Badge variant="neutral">
          <CandlestickChartIcon />
          Trading
        </Badge>
      </div>
      <Ledger
        rows={[
          ["Up to", <span className="font-medium">{amount} <span className="font-normal text-muted-foreground">of USDC</span></span>],
          ...(request.reason && WHY[request.reason]
            ? [["Why it asks", <span className="break-words">{WHY[request.reason]}</span>] as [React.ReactNode, React.ReactNode]]
            : []),
          ["Token", <span className="font-mono text-xs break-all" translate="no">{token}</span>],
        ]}
      />
      {shown && !tr && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>Trading is off in {who}’s guardrails, so it can’t make this buy even if you approve it.</AlertDescription>
        </Alert>
      )}
      {offList && (
        <Alert variant="warning">
          <TriangleAlertIcon />
          <AlertDescription>{name} isn’t a token {who} may buy, so it can’t make this buy even if you approve it.</AlertDescription>
        </Alert>
      )}
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        Approving lets {who} make one buy of {name} for up to {amount}, within the next 30 minutes. Every other trading
        rule still applies: its size, its stops, its price protection. Your browser signs it with {who}’s key: nothing to
        confirm in your wallet.
      </p>
      <StatusAlert status={t.status.approve} />
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => void approve()} disabled={t.busy.approve || done}>
          {t.busy.approve ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
          {done ? "Approved" : t.busy.approve ? "Approving…" : `Approve ${amount}`}
        </Button>
        <Button variant="outline" asChild>
          <a href="#/overview">{done ? "Done" : "Don’t approve"}</a>
        </Button>
      </div>
    </Panel>
  )
}

export function ApprovePage() {
  const t = useTyphoon()
  const { request, trade, error } = useRequest()
  let body: React.ReactNode
  if (error) body = <Alert variant="warning"><TriangleAlertIcon /><AlertDescription>{error}</AlertDescription></Alert>
  else if (!t.connected) body = <ConnectEmpty title="Connect the wallet that owns this agent" description="Only your wallet can approve what your agent buys." />
  else if (t.unsupportedNetwork) body = <UnsupportedNetwork />
  else if (t.loading) body = <PageSkeleton layout="form" />
  else if (t.locked) body = <LockedEmpty />
  else body = trade ? <TradeRequest request={trade} /> : <Request request={request!} />
  return (
    <div className="flex flex-col">
      <PageHeader
        title={trade ? "Approve a buy" : "Approve a purchase"}
        description={trade ? "Check what your agent wants to buy before it trades." : "Check what your agent wants to buy before it pays."}
      />
      {body}
    </div>
  )
}
