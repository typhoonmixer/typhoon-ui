import {
  ArrowLeftRightIcon,
  ArrowUpRightIcon,
  BlocksIcon,
  CandlestickChartIcon,
  LockKeyholeIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  WalletIcon,
} from "lucide-react"
import * as React from "react"

import { RequireVault } from "@/components/typhoon/gate"
import { PageHeader } from "@/components/typhoon/layout"
import { Input } from "@/components/ui/input"
import { matchesHistory } from "@/lib/history-search"
import { isBnb } from "@/lib/network-choice"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Address } from "@/components/typhoon/address"
import { formatAmount } from "@/lib/typhoon/format"
import type { AgentTx } from "@/lib/typhoon/history"
import { protocolName } from "@/lib/typhoon/networks"
import { useTyphoon } from "@/lib/typhoon/store"
import { formatUnits } from "@/lib/units"

/** A link to the transaction on a public block explorer (Voyager, or BscScan on BNB Chain). */
function txUrl(chainId: string, hash: string): string {
  if (isBnb(chainId)) return `https://testnet.bscscan.com/tx/${hash}`
  const base = chainId === "SN_MAIN" ? "https://voyager.online" : "https://sepolia.voyager.online"
  return `${base}/tx/${hash}`
}

const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })
const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })

/** "Just now", "12 min ago", "3 h ago", or the date and time. */
function when(seconds: number): string {
  const d = new Date(seconds * 1000)
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000))
  if (s < 60) return "Just now"
  if (s < 3600) return `${Math.round(s / 60)} min ago`
  if (s < 86400) return `${Math.round(s / 3600)} h ago`
  return `${DAY.format(d)}, ${TIME.format(d)}`
}

function Amounts({ tx, sign }: { tx: AgentTx; sign: string }) {
  const t = useTyphoon()
  if (tx.out.length === 0) return <span className="text-sm text-muted-foreground">—</span>
  return (
    <span className="flex flex-col items-end">
      {tx.out.map((o) => (
        <span key={o.token.toString()} className="text-right text-sm font-medium wrap-anywhere tabular-nums">
          {sign}
          {formatAmount(formatUnits(o.amount, o.decimals ?? 18))}{" "}
          <span className="text-muted-foreground">{t.tokenName(`0x${o.token.toString(16)}`)}</span>
        </span>
      ))}
    </span>
  )
}

function Row({ tx }: { tx: AgentTx }) {
  const t = useTyphoon()
  const symbol = (token: bigint) => t.tokenName(`0x${token.toString(16)}`)
  let Icon: typeof SendIcon
  let title: React.ReactNode
  let detail: React.ReactNode
  if (tx.trade) {
    Icon = CandlestickChartIcon
    title = tx.trade === "buy" ? `Bought ${tx.back.map(symbol).join(", ")}` : `Sold ${tx.out.map((o) => symbol(o.token)).join(", ")}`
    detail = "Its gains stay private"
  } else if (tx.kind === "app") {
    Icon = BlocksIcon
    title = (tx.adapter !== undefined && protocolName(tx.adapter)) || "An app"
    detail = tx.back.length > 0 ? `Got back ${tx.back.map(symbol).join(", ")}` : null
  } else if (tx.kind === "wallet") {
    Icon = WalletIcon
    title = "Withdrawal"
    detail = tx.to !== undefined && (
      <span className="flex min-w-0 items-center gap-1">
        To <Address value={tx.to} className="[&_code]:text-xs" />
      </span>
    )
  } else {
    Icon = SendIcon
    title = "Private payment"
    detail = isBnb(t.settings.chainId) ? "Inside Veil, recipient hidden" : "Inside STRK20, recipient hidden"
  }
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_minmax(0,40%)] items-center gap-3 border-b px-4 py-3.5 last:border-b-0 sm:grid-cols-[auto_minmax(0,1fr)_minmax(0,36%)] sm:px-5">
      <span className="hidden size-9 items-center justify-center rounded-full bg-muted text-muted-foreground sm:flex" aria-hidden>
        <Icon className="size-4" />
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium wrap-anywhere">{title}</span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {tx.time !== undefined ? (
            <time dateTime={new Date(tx.time * 1000).toISOString()} title={new Date(tx.time * 1000).toLocaleString()}>
              {when(tx.time)}
            </time>
          ) : (
            <span>Block {tx.block.toLocaleString()}</span>
          )}
          {detail && <span aria-hidden>·</span>}
          {detail}
        </span>
      </span>
      <span className="flex flex-col items-end gap-0.5">
        <Amounts tx={tx} sign="−" />
        {tx.hash && (
          <a
            href={txUrl(t.settings.chainId, tx.hash)}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Receipt
            <ArrowUpRightIcon className="size-3" aria-hidden />
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        )}
      </span>
    </li>
  )
}

function List({ rows, empty, filtered }: { rows: AgentTx[]; empty: string; filtered: boolean }) {
  const t = useTyphoon()
  const all = t.session.history ?? []
  const more = all.length > 0 && all[all.length - 1].n > 1
  if (rows.length === 0 && !more)
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-1.5 px-6 py-10 text-center">
        <p className="text-sm font-medium">{filtered ? "No matches" : "Nothing yet"}</p>
        <p className="max-w-[40ch] text-[0.8125rem] text-muted-foreground">{empty}</p>
      </div>
    )
  return (
    <>
      {rows.length > 0 ? (
        <ol className="flex flex-col">
          {rows.map((tx) => (
            <Row key={tx.n} tx={tx} />
          ))}
        </ol>
      ) : (
        <p className="px-5 py-8 text-center text-[0.8125rem] text-muted-foreground">{empty}</p>
      )}
      {more && (
        <div className="flex justify-center border-t px-5 py-3">
          <Button variant="ghost" size="sm" onClick={() => void t.readHistory(true)} disabled={t.historyReading}>
            {t.historyReading && <Spinner data-icon="inline-start" />}
            Show older
          </Button>
        </div>
      )}
    </>
  )
}

function Body({ kind }: { kind: "transfers" | "apps" }) {
  const t = useTyphoon()
  const s = t.session
  const name = t.vaultLabel
  const [query, setQuery] = React.useState("")
  if (s.viewingKeyError) return <p className="px-5 py-6 text-sm text-muted-foreground">{s.viewingKeyError}</p>
  if (s.viewingKey === undefined)
    return (
      <p className="flex items-start gap-2.5 px-5 py-6 text-sm leading-relaxed text-muted-foreground">
        <LockKeyholeIcon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
        <span>Hidden because the signature was skipped when you connected.</span>
        <Button variant="link" className="h-auto p-0 text-sm" onClick={() => void t.loadAgent()} disabled={t.busy.details}>
          Show details
        </Button>
      </p>
    )
  if (s.historyFailed && !s.history)
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
        <p className="text-sm text-muted-foreground">We couldn’t read {name}’s history. Check your connection and try again.</p>
        <Button variant="outline" size="sm" onClick={() => void t.readHistory()}>
          <RefreshCwIcon data-icon="inline-start" />
          Try again
        </Button>
      </div>
    )
  if (!s.history)
    return (
      <div role="status" className="flex flex-col">
        <span className="sr-only">Reading {name}’s history…</span>
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3 border-b px-5 py-3.5 last:border-b-0">
            <Skeleton className="size-9 rounded-full" />
            <div className="flex flex-col gap-1.5">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-3 w-24" />
            </div>
            <Skeleton className="ml-auto h-3.5 w-20" />
          </div>
        ))}
      </div>
    )
  const items = s.history.filter((tx) => (kind === "apps" ? tx.kind === "app" : tx.kind !== "app"))
  const rows = items.filter((tx) => matchesHistory(tx, query, (id) => t.tokenName("0x" + id.toString(16)), protocolName))
  const filtered = Boolean(query.trim())
  return (
    <>
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/25 px-4 py-3 sm:px-5">
          <label className="relative min-w-0 flex-1">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-faint" aria-hidden />
            <Input
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search loaded transactions"
              placeholder={kind === "apps" ? "App, token or hash" : "Token, address or hash"}
              className="h-10 bg-card pl-9"
            />
          </label>
          {filtered && <Button variant="ghost" size="sm" onClick={() => setQuery("")}>Clear</Button>}
        </div>
      )}
      <span className="sr-only" role="status">{rows.length} loaded transactions shown</span>
      <List
        rows={rows}
        filtered={filtered}
        empty={filtered ? "No loaded transactions match this search." : kind === "apps"
          ? `When ${name} uses a DeFi app, its activity appears here.`
          : `Private payments and withdrawals by ${name} appear here.`}
      />
    </>
  )
}

export function HistoryPage() {
  const t = useTyphoon()
  return (
    <div>
      <PageHeader title="Transaction history" description="Review agent transfers and DeFi transactions. Searches stay in this tab." />
      <RequireVault>
        <AgentHistory key={String(t.session.vault)} />
      </RequireVault>
    </div>
  )
}

/** Everything the agent did: its payments, and what it did in apps. Read from the chain in this tab. */
export function AgentHistory() {
  const t = useTyphoon()
  const s = t.session
  const [tab, setTab] = React.useState<"transfers" | "apps">("transfers")
  // Counts only once the whole history is read (the oldest shown is the first).
  const complete = s.history !== undefined && (s.history.length === 0 || s.history[s.history.length - 1].n === 1)
  const count = (kind: "transfers" | "apps") =>
    complete ? s.history!.filter((tx) => (kind === "apps" ? tx.kind === "app" : tx.kind !== "app")).length : undefined
  React.useEffect(() => {
    if (s.viewingKey !== undefined && !s.history && !s.historyFailed) void t.readHistory()
    // Read once the keys are open; the store keeps it while this agent is selected.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.viewingKey, s.vault])
  const trigger =
    "h-8 flex-none gap-2 rounded-none px-1 data-[state=active]:text-foreground group-data-[variant=line]/tabs-list:after:bottom-[-9px]"
  return (
    <section className="surface flex min-w-0 flex-col overflow-hidden" aria-labelledby="history-title">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h3 id="history-title" className="heading text-[1.0625rem] leading-6">
            {t.vaultLabel}’s activity
          </h3>
          <p className="text-[0.8125rem] text-muted-foreground">
            Read from {isBnb(t.settings.chainId) ? "BNB Chain" : "Starknet"}. Private payment recipients stay hidden.
          </p>
        </div>
        {s.history && (
          <Button variant="ghost" size="sm" onClick={() => void t.readHistory()} disabled={t.historyReading}>
            {t.historyReading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
            Check for new
          </Button>
        )}
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as "transfers" | "apps")} className="gap-0">
        <TabsList variant="line" aria-label="History" className="h-10 w-full justify-start gap-2 border-b px-2 sm:gap-5 sm:px-5 [&_svg]:max-sm:hidden">
          <TabsTrigger value="transfers" className={trigger}>
            <ArrowLeftRightIcon />
            Transfers
            {count("transfers") !== undefined && <Count n={count("transfers")!} />}
          </TabsTrigger>
          <TabsTrigger value="apps" className={trigger}>
            <BlocksIcon />
            {isBnb(t.settings.chainId) ? "Trades" : "DeFi apps"}
            {count("apps") !== undefined && <Count n={count("apps")!} />}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="transfers" className="outline-none">
          <Body key={String(s.vault)} kind="transfers" />
        </TabsContent>
        <TabsContent value="apps" className="outline-none">
          <Body key={String(s.vault)} kind="apps" />
        </TabsContent>
      </Tabs>
    </section>
  )
}

function Count({ n }: { n: number }) {
  return (
    <span className="num rounded-full bg-muted px-1.5 text-[0.6875rem] leading-4 text-muted-foreground">{n}</span>
  )
}
