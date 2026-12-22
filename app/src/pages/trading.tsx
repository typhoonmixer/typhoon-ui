// The Trading page: how the selected agent is trading (its money, today's result, its positions and
// their stops, what holds its buys back) and the owner's controls (ask before every buy, restart
// after the drawdown stop, pause the agent, take money out). Read with the viewing key, like the
// limits; the rules themselves are set under Guardrails > Trading. Technical detail: docs/TRADING.md.
import * as React from "react"
import {
  CandlestickChartIcon,
  CircleAlertIcon,
  CoinsIcon,
  PauseIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  TrendingDownIcon,
  WalletIcon,
} from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { RequireVault } from "@/components/typhoon/gate"
import { Ledger, PageHeader, Panel, Section, StatCard } from "@/components/typhoon/layout"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { hrefOf } from "@/lib/router"
import { type TradingSnapshot, useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

const USD = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })
/** USD with 6 decimals, as money. */
const money = (units: bigint): string => USD.format(Number(units) / 1e6)
const signed = (units: bigint): string => (units > 0n ? `+${money(units)}` : money(units))
const when = (secs: bigint): string =>
  new Date(Number(secs) * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })
function heldFor(secs: bigint): string {
  const m = Number(secs) / 60
  if (m < 60) return `${Math.max(1, Math.round(m))} min`
  const h = m / 60
  return h < 48 ? `${Math.round(h)} h` : `${Math.round(h / 24)} days`
}
const STOPS: Record<string, string> = {
  stop: "Stop hit",
  time: "Time stop",
  flat: "Flat too long",
  "max-hold": "Held too long",
  drain: "Market draining",
}

function useTrading(): { snap?: TradingSnapshot; reading: boolean; reload: () => void } {
  const t = useTyphoon()
  const [reading, setReading] = React.useState(false)
  const { refreshTrading } = t
  const vault = t.session.vault
  const reload = React.useCallback(() => {
    setReading(true)
    void refreshTrading().finally(() => setReading(false))
  }, [refreshTrading])
  // The first read when an agent is shown (the page shows a skeleton meanwhile).
  React.useEffect(() => {
    if (vault !== undefined) void refreshTrading()
  }, [vault, refreshTrading])
  return { snap: t.session.trading, reading, reload }
}

/** What holds the agent's buys back right now, most serious first. */
function Notices({ snap }: { snap: TradingSnapshot }) {
  const t = useTyphoon()
  const who = t.vaultLabel
  const v = snap.view
  const hit = v.positions.filter((p) => p.stopHit)
  const out: React.ReactNode[] = []
  if (hit.length)
    out.push(
      <Alert key="stop" variant="destructive">
        <CircleAlertIcon />
        <AlertTitle>{who} must sell first</AlertTitle>
        <AlertDescription>
          {hit.map((p) => `${t.tokenName(`0x${p.token.toString(16)}`)} (${STOPS[p.stopHit!]})`).join(", ")}: until it sells, it
          can’t do anything else.
        </AlertDescription>
      </Alert>
    )
  if (v.ddStopped)
    out.push(
      <Alert key="dd" variant="warning">
        <TrendingDownIcon />
        <AlertTitle>Buying stopped</AlertTitle>
        <AlertDescription>
          Its money fell {v.drawdownFloor !== undefined ? `to ${money(v.drawdownFloor)} or below` : "too far below its high"} (its
          high was {money(v.hwm)}). It can still sell. Restart below when you’re ready.
        </AlertDescription>
      </Alert>
    )
  if (v.restartPending)
    out.push(
      <Alert key="restart">
        <RotateCcwIcon />
        <AlertDescription>Your restart is in force: its next trade starts the book over from {money(v.equity)}.</AlertDescription>
      </Alert>
    )
  if (v.buysNeedApproval === "daily-cap")
    out.push(
      <Alert key="cap" variant="warning">
        <CircleAlertIcon />
        <AlertDescription>Today’s loss limit is reached: {who} asks you before any buy until its day starts over.</AlertDescription>
      </Alert>
    )
  if (v.pausedUntil !== undefined)
    out.push(
      <Alert key="pause" variant="warning">
        <PauseIcon />
        <AlertDescription>
          After {v.streak} losing sales in a row, {who} asks you before any buy until {when(v.pausedUntil)}.
        </AlertDescription>
      </Alert>
    )
  if (snap.appliesAt !== undefined)
    out.push(
      <Alert key="wait">
        <ShieldCheckIcon />
        <AlertDescription>
          Your latest changes loosen some rules: they apply from {when(snap.appliesAt)}. Until then the stricter of the old and
          new rules hold.
        </AlertDescription>
      </Alert>
    )
  return out.length ? <div className="flex flex-col gap-3">{out}</div> : null
}

function Positions({ snap }: { snap: TradingSnapshot }) {
  const t = useTyphoon()
  const v = snap.view
  if (!v.positions.length)
    return <p className="text-sm text-muted-foreground">No open positions. {t.vaultLabel} holds only USDC for trading right now.</p>
  return (
    <div className="-mx-1 overflow-x-auto">
      <table className="w-full min-w-[36rem] text-sm">
        <thead>
          <tr className="border-b text-left text-[0.8125rem] text-muted-foreground">
            <th className="px-1 py-2 font-normal">Token</th>
            <th className="px-1 py-2 text-right font-normal">Cost</th>
            <th className="px-1 py-2 text-right font-normal">Worth now</th>
            <th className="px-1 py-2 text-right font-normal">Result</th>
            <th className="px-1 py-2 text-right font-normal">Held</th>
            <th className="px-1 py-2 text-right font-normal">Stops</th>
          </tr>
        </thead>
        <tbody>
          {v.positions.map((p) => {
            const token = `0x${p.token.toString(16)}`
            return (
              <tr key={token} className="border-b last:border-b-0">
                <td className="px-1 py-2.5 font-medium">{t.tokenName(token)}</td>
                <td className="num px-1 py-2.5 text-right">{money(p.cost)}</td>
                <td className="num px-1 py-2.5 text-right">{p.valueUsd !== undefined ? money(p.valueUsd) : "—"}</td>
                <td
                  className={cn(
                    "num px-1 py-2.5 text-right",
                    p.openPnl !== undefined && p.openPnl < 0n && "text-destructive",
                    p.openPnl !== undefined && p.openPnl > 0n && "text-success"
                  )}
                >
                  {p.openPnl !== undefined ? signed(p.openPnl) : "—"}
                </td>
                <td className="num px-1 py-2.5 text-right">{heldFor(snap.now - p.openedAt)}</td>
                <td className="px-1 py-2.5 text-right">
                  {p.stopHit ? <Badge variant="destructive">{STOPS[p.stopHit]}</Badge> : <Badge variant="neutral">Holding</Badge>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="mt-3 text-xs text-muted-foreground">
        “Worth now” uses the latest price Typhoon kept for each token
        {Object.keys(snap.markedAt).length ? "" : " (none yet)"}; a position without one counts at its cost.
      </p>
    </div>
  )
}

function Controls({ snap }: { snap: TradingSnapshot }) {
  const t = useTyphoon()
  const who = t.vaultLabel
  const v = snap.view
  const info = t.session.info
  const rulesShown = t.session.draftSaved && Boolean(t.session.draft.trading)
  const busy = t.busy.guardrails
  return (
    <Section
      id="trading-controls"
      title="Your controls"
      description={`Each change is signed by your wallet and checked in ${who}’s next trade. Stricter changes apply at once.`}
    >
      <div className="flex flex-col gap-4">
        <Ledger
          rows={[
            [
              "Buying",
              v.rules.auto ? `On its own up to ${money(v.rules.autoMaxUsd)}, asks you above` : "Asks you before every buy",
            ],
            ["Selling", "Always allowed, on its own"],
            ["Taking money out", v.rules.noWithdrawals ? "Only you, from Funding" : `${who} may pay and withdraw within its other guardrails`],
          ]}
        />
        {!rulesShown && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" size="sm" onClick={() => void t.loadAgent()} disabled={t.busy.details}>
              {t.busy.details ? <Spinner data-icon="inline-start" /> : <ShieldCheckIcon data-icon="inline-start" />}
              {t.busy.details ? "Waiting for your wallet…" : "Show saved rules"}
            </Button>
            <span className="text-xs text-muted-foreground">Needed once to change them from here. Free, sends nothing.</span>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {v.rules.auto && (
            <Button variant="outline" disabled={!rulesShown || busy} onClick={() => void t.changeTrading("ask")}>
              {busy ? <Spinner data-icon="inline-start" /> : <ShieldCheckIcon data-icon="inline-start" />}
              Ask me before every buy
            </Button>
          )}
          {v.ddStopped && !v.restartPending && (
            <Button disabled={!rulesShown || busy} onClick={() => void t.changeTrading("restart")}>
              {busy ? <Spinner data-icon="inline-start" /> : <RotateCcwIcon data-icon="inline-start" />}
              Restart buying
            </Button>
          )}
          {info &&
            (info.paused ? (
              <Button variant="outline" disabled={t.busy.controls} onClick={() => void t.agentControl("unpause")}>
                {t.busy.controls ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                Resume {who}
              </Button>
            ) : (
              <Button variant="outline" disabled={t.busy.controls} onClick={() => void t.agentControl("pause")}>
                {t.busy.controls ? <Spinner data-icon="inline-start" /> : <PauseIcon data-icon="inline-start" />}
                Pause {who}
              </Button>
            ))}
          <Button variant="ghost" asChild>
            <a href={hrefOf("funding")}>
              <WalletIcon data-icon="inline-start" />
              Take money out
            </a>
          </Button>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Pausing stops everything at once, selling included. A restart, like any looser change, waits{" "}
          {Number(v.rules.coolOffSecs) / 3600} hours. When a buy needs your OK, {who} sends you a link to approve it. To change
          the rules themselves, go to{" "}
          <a href="#/guardrails?tab=trading" className="font-medium text-foreground underline underline-offset-4">
            Guardrails › Trading
          </a>
          .
        </p>
        <StatusAlert status={t.status.trading} />
        <StatusAlert status={t.status.guardrails} />
        <StatusAlert status={t.status.controls} />
      </div>
    </Section>
  )
}

function Board() {
  const t = useTyphoon()
  const who = t.vaultLabel
  const { snap, reading, reload } = useTrading()
  const off = !snap && t.session.draftSaved && !t.session.draft.trading
  if (!snap && (off || (!reading && t.session.limits)))
    return (
      <Panel className="flex max-w-2xl flex-col items-start gap-4 p-6">
        <CandlestickChartIcon className="size-6 text-muted-foreground" aria-hidden />
        <div className="flex flex-col gap-1">
          <h2 className="heading text-lg">Trading is off</h2>
          <p className="text-sm text-muted-foreground">
            Turn it on under Guardrails › Trading to let {who} buy and sell tokens for you, inside rules it can’t break.
          </p>
        </div>
        <Button asChild>
          <a href="#/guardrails?tab=trading">Set up trading</a>
        </Button>
      </Panel>
    )
  if (!snap)
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
    )
  const v = snap.view
  const result = v.equity - v.rules.bankUsd
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {snap.fresh
            ? `${who} hasn’t traded under these rules yet.`
            : `Last trade ${when(snap.lastAt)}. Read ${when(snap.now)}.`}
        </p>
        <Button variant="outline" size="sm" onClick={reload} disabled={reading}>
          {reading ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
          Refresh
        </Button>
      </div>
      <Notices snap={snap} />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          icon={CoinsIcon}
          label="Its money now"
          value={money(v.equity)}
          hint={`${signed(result)} on the ${money(v.rules.bankUsd)} it trades with. Open gains count once sold.`}
          tone={result < 0n ? "warning" : "success"}
        />
        <StatCard
          icon={CandlestickChartIcon}
          label="Today"
          value={signed(v.dayResult)}
          hint={v.dayCap !== undefined ? `${money(v.dayCapLeft ?? 0n)} left before it asks you (limit ${money(v.dayCap)})` : "No daily loss limit"}
          tone={v.dayCapLeft === 0n ? "danger" : v.dayResult < 0n ? "warning" : "default"}
        />
        <StatCard
          icon={TrendingDownIcon}
          label="Stops buying at"
          value={v.drawdownFloor !== undefined ? money(v.drawdownFloor) : "—"}
          hint={v.drawdownFloor !== undefined ? `${v.rules.drawdownBps / 100}% below its high of ${money(v.hwm)}` : "No stop below the high"}
          tone={v.ddStopped ? "danger" : "default"}
        />
        <StatCard
          icon={ShieldCheckIcon}
          label="Open positions"
          value={`${v.positions.length} of ${v.rules.maxPositions}`}
          hint={v.streak ? `${v.streak} losing ${v.streak === 1 ? "sale" : "sales"} in a row` : "No losing streak"}
          tone={v.locked ? "danger" : "default"}
        />
      </div>
      <Section id="trading-positions" title="Positions" description={`What ${who} holds, and whether a stop says it must sell.`}>
        <Positions snap={snap} />
      </Section>
      {v.cooldowns.length > 0 && (
        <Section id="trading-cooldowns" title="Waiting to buy again" description="Tokens it sold at a loss: buying them again needs your OK until then.">
          <Ledger rows={v.cooldowns.map((c) => [t.tokenName(`0x${c.token.toString(16)}`), `until ${when(c.until)}`])} />
        </Section>
      )}
      <Controls snap={snap} />
    </div>
  )
}

export function TradingPage() {
  const t = useTyphoon()
  return (
    <div className="flex flex-col">
      <PageHeader
        title="Trading"
        description={`How ${t.connected && t.session.vault !== undefined ? t.vaultLabel : "your agent"} is trading for you, and your controls to slow it down or stop it.`}
      />
      <RequireVault>
        <Board />
      </RequireVault>
    </div>
  )
}
