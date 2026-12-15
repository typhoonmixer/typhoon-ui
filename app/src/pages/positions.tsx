import * as React from "react"
import {
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  GlobeIcon,
  LayersIcon,
  LockKeyholeIcon,
  RefreshCwIcon,
  ScaleIcon,
  WalletCardsIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { RequireVault } from "@/components/typhoon/gate"
import { PageHeader, StatCard } from "@/components/typhoon/layout"
import { formatAmount } from "@/lib/typhoon/format"
import {
  type AppPositions,
  DEFI_APPS,
  type DefiApp,
  type PositionRow,
  type Prediction,
  positionCount,
  readDefiPositions,
  totalUsd,
} from "@/lib/typhoon/positions"
import { useTyphoon } from "@/lib/typhoon/store"
import { formatUnits } from "@/lib/units"
import { cn } from "@/lib/utils"

const USD = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})
const usd = (n: number): string =>
  n > 0 && n < 0.01 ? "< $0.01" : USD.format(n)
const logoSrc = (app: DefiApp): string => import.meta.env.BASE_URL + app.logo

/** Positions read for one agent, kept while the tab is open so coming back is instant. */
const cache = new Map<string, AppPositions[]>()

type Read = { state: "loading" } | { state: "done"; apps: AppPositions[] }

function usePositions(): { read: Read; reload: () => void; reading: boolean } {
  const t = useTyphoon()
  const s = t.session
  const vault = s.vault
  const viewingKey = s.viewingKey
  const balances = s.balances
  const key =
    vault !== undefined ? t.settings.chainId + ":" + vault.toString(16) : ""
  const [nonce, setNonce] = React.useState(0)
  // The read that finished last, tagged with what it was read for.
  const [done, setDone] = React.useState<
    { tag: string; apps: AppPositions[] } | undefined
  >(undefined)
  const provider = s.account?.provider ?? s.readProvider
  // The private balance is read by the store; wait for it (or for its failure).
  const ready =
    vault !== undefined &&
    viewingKey !== undefined &&
    !!provider &&
    (balances !== undefined || s.balancesFailed)
  const tag =
    key +
    ":" +
    nonce +
    ":" +
    (balances === undefined
      ? "none"
      : balances
          .map((b) => b.token.toString(16) + "=" + b.amount.toString())
          .join(","))

  React.useEffect(() => {
    if (!ready) return
    let live = true
    void readDefiPositions({
      provider,
      chainId: t.settings.chainId,
      registry: t.settings.registry,
      vault,
      viewingKey,
      balances,
      pool: s.info?.pool,
    }).then((apps) => {
      cache.set(key, apps)
      if (live) setDone({ tag, apps })
    })
    return () => {
      live = false
    }
    // Read again when the agent, its keys, its balance or the owner's refresh change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tag, ready])

  const apps = done?.tag === tag ? done.apps : cache.get(key)
  return {
    read: apps ? { state: "done", apps } : { state: "loading" },
    reading: done?.tag !== tag,
    reload: () => {
      void t.refresh()
      setNonce((n) => n + 1)
    },
  }
}

function amountText(r: PositionRow): string {
  return formatAmount(formatUnits(r.amount, r.decimals)) + " " + r.symbol
}

function Logo({ app, className }: { app: DefiApp; className?: string }) {
  return (
    <img
      src={logoSrc(app)}
      alt=""
      width={44}
      height={44}
      loading="lazy"
      decoding="async"
      className={cn(
        "size-11 shrink-0 rounded-xl object-cover shadow-xs ring-1 ring-border",
        className
      )}
    />
  )
}

function Row({ r }: { r: PositionRow }) {
  const debt = r.side === "debt"
  return (
    <li className="flex items-center justify-between gap-4 py-3.5 first:pt-1 last:pb-1">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium">{r.label}</span>
        {r.detail && (
          <span className="truncate text-[0.8125rem] text-muted-foreground">
            {r.detail}
          </span>
        )}
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
        <span
          className={cn("num text-sm font-medium", debt && "text-destructive")}
        >
          {debt ? "− " : ""}
          {amountText(r)}
        </span>
        <span className="num text-[0.8125rem] text-muted-foreground">
          {r.usd !== undefined
            ? (debt ? "− " : "") + usd(r.usd)
            : "No dollar price yet"}
        </span>
      </div>
    </li>
  )
}

const SHARES = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 })

/** A signed dollar amount: "+$12.40", "−$3.10". */
const signedUsd = (n: number): string =>
  (n > 0 ? "+" : n < 0 ? "−" : "") + usd(Math.abs(n)).replace("< ", "")

function PredictionRow({ p }: { p: Prediction }) {
  const [broken, setBroken] = React.useState(false)
  return (
    <li className="flex items-start gap-3 py-3.5 first:pt-1 last:pb-1">
      {p.icon && !broken ? (
        <img
          src={p.icon}
          alt=""
          width={36}
          height={36}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="size-9 shrink-0 rounded-lg object-cover ring-1 ring-border"
        />
      ) : (
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-faint"
          aria-hidden
        >
          <ScaleIcon className="size-4" />
        </span>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm leading-5 font-medium">{p.title}</span>
          {p.claimable && (
            <Badge className="bg-success/15 font-normal text-success">
              Ready to claim
            </Badge>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[0.8125rem] sm:grid-cols-4">
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Outcome</dt>
            <dd className="font-medium">{p.outcome || "—"}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Shares</dt>
            <dd className="num font-medium">{SHARES.format(p.shares)}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Value now</dt>
            <dd className="num font-medium">{usd(p.value)}</dd>
          </div>
          <div className="flex flex-col">
            <dt className="text-muted-foreground">Profit/loss</dt>
            <dd
              className={cn(
                "num font-medium",
                p.pnl !== undefined && p.pnl > 0 && "text-success",
                p.pnl !== undefined && p.pnl < 0 && "text-destructive"
              )}
            >
              {p.pnl === undefined ? "—" : signedUsd(p.pnl)}
            </dd>
          </div>
        </dl>
      </div>
    </li>
  )
}

function Neutral({
  icon: Icon,
  title,
  text,
  action,
}: {
  icon: typeof GlobeIcon
  title: string
  text: string
  action?: React.ReactNode
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg bg-muted/50 px-4 py-3.5">
      <Icon className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          {text}
        </span>
        {action && <div className="pt-1.5">{action}</div>}
      </div>
    </div>
  )
}

/** What a card says, for its total and count. */
const countLabel = (n: number): string =>
  n + (n === 1 ? " open position" : " open positions")

function totalText(result: AppPositions): string {
  const value = totalUsd([result])
  const count = positionCount(result)
  return count > 0 && value.unpriced === count ? "—" : usd(value.usd)
}

function CardHead({ app }: { app: DefiApp }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Logo app={app} className="size-10 rounded-[0.625rem]" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        <span className="heading truncate text-[0.9375rem] leading-5">
          {app.name}
        </span>
        <Badge variant="secondary" className="font-normal">
          {app.category}
        </Badge>
      </div>
    </div>
  )
}

/** A quiet card: nothing open, not on this network, or not read. */
function QuietCard({
  app,
  kind,
  onRetry,
}: {
  app: DefiApp
  kind: "empty" | "unavailable" | "soon" | "error"
  onRetry: () => void
}) {
  return (
    <section
      className="surface flex h-full min-w-0 flex-col gap-4 p-5"
      aria-label={app.name}
    >
      <CardHead app={app} />
      <div className="mt-auto flex min-h-5 items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
        {kind === "error" ? (
          <>
            <CircleAlertIcon
              className="size-3.5 shrink-0 text-faint"
              aria-hidden
            />
            <span>Couldn’t load</span>
            <span aria-hidden>·</span>
            <button
              type="button"
              onClick={onRetry}
              className="-mx-1 rounded-md px-1 font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              Try again
            </button>
          </>
        ) : kind === "soon" ? (
          <>
            <ClockIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
            <span>Coming soon</span>
          </>
        ) : kind === "unavailable" ? (
          <>
            <GlobeIcon className="size-3.5 shrink-0 text-faint" aria-hidden />
            <span>Not available on this network</span>
          </>
        ) : (
          <span>
            {app.id === "offmarket"
              ? "No open predictions"
              : "No open positions"}
          </span>
        )}
      </div>
    </section>
  )
}

/** A card with positions: the total and the count; opens all of them in a panel. */
function OpenCard({
  app,
  result,
  onOpen,
}: {
  app: DefiApp
  result: AppPositions
  onOpen: () => void
}) {
  const count = positionCount(result)
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      aria-label={
        "View " +
        app.name +
        " positions: " +
        countLabel(count) +
        ", " +
        totalText(result)
      }
      className="surface group flex h-full min-w-0 cursor-pointer flex-col gap-4 p-5 text-left transition-[box-shadow,transform,border-color] duration-150 outline-none hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <div className="flex items-start gap-3">
        <CardHead app={app} />
      </div>
      <div className="mt-auto flex items-end justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Total value</span>
          <span className="heading num text-2xl leading-8 tracking-tight">
            {totalText(result)}
          </span>
        </div>
        <span className="num pb-1 text-[0.8125rem] whitespace-nowrap text-muted-foreground">
          {countLabel(count)}
        </span>
      </div>
      <span className="-mx-5 -mb-5 flex items-center justify-between gap-2 rounded-b-[inherit] border-t border-border bg-muted/50 px-5 py-2.5 text-[0.8125rem] font-medium text-foreground transition-colors group-hover:bg-muted">
        Click to open the positions
        <ChevronRightIcon
          className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
          aria-hidden
        />
      </span>
    </button>
  )
}

function AppCard({
  app,
  result,
  onRetry,
  onOpen,
}: {
  app: DefiApp
  result: AppPositions
  onRetry: () => void
  onOpen: () => void
}) {
  if (result.state === "ok" && positionCount(result) > 0)
    return <OpenCard app={app} result={result} onOpen={onOpen} />
  const kind =
    result.state === "error"
      ? "error"
      : result.state === "unavailable"
        ? result.reason === "soon"
          ? "soon"
          : "unavailable"
        : "empty"
  return <QuietCard app={app} kind={kind} onRetry={onRetry} />
}

/** All of one app's positions, in a panel from the right (full width on a phone). */
function PositionsPanel({
  open,
  onOpenChange,
  app,
  result,
  onRefresh,
  reading,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  app: DefiApp | undefined
  result: AppPositions | undefined
  onRefresh: () => void
  reading: boolean
}) {
  const count = result ? positionCount(result) : 0
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
      >
        {app && result && (
          <>
            <SheetHeader className="gap-4 border-b px-5 pt-5 pb-5 sm:px-6">
              <div className="flex items-center gap-3 pr-8">
                <Logo app={app} />
                <div className="flex min-w-0 flex-col gap-1">
                  <SheetTitle className="heading truncate text-lg leading-6">
                    {app.name} positions
                  </SheetTitle>
                  <SheetDescription className="flex items-center gap-2 text-[0.8125rem]">
                    <Badge variant="secondary" className="font-normal">
                      {app.category}
                    </Badge>
                  </SheetDescription>
                </div>
              </div>
              <div className="flex items-end justify-between gap-3">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs text-muted-foreground">
                    Total value
                  </span>
                  <span className="heading num text-2xl leading-8 tracking-tight">
                    {totalText(result)}
                  </span>
                </div>
                <div className="flex items-center gap-3 pb-0.5">
                  <span className="num text-[0.8125rem] whitespace-nowrap text-muted-foreground">
                    {countLabel(count)}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={onRefresh}
                    disabled={reading}
                  >
                    {reading ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <RefreshCwIcon data-icon="inline-start" />
                    )}
                    {reading ? "Updating…" : "Refresh"}
                  </Button>
                </div>
              </div>
              {result.state === "error" && (
                <p className="flex items-center gap-1.5 text-[0.8125rem] text-muted-foreground">
                  <CircleAlertIcon className="size-3.5 shrink-0" aria-hidden />
                  Couldn’t update just now. Showing what was read last.
                </p>
              )}
            </SheetHeader>
            <ScrollArea className="min-h-0 flex-1">
              <div className="px-5 py-2 sm:px-6">
                {count > 0 ? (
                  <ul className="flex flex-col divide-y">
                    {result.rows.map((r) => (
                      <Row key={r.key} r={r} />
                    ))}
                    {result.predictions?.map((p) => (
                      <PredictionRow key={p.key} p={p} />
                    ))}
                  </ul>
                ) : (
                  <p className="py-10 text-center text-sm text-muted-foreground">
                    No open positions here anymore.
                  </p>
                )}
                {result.notes?.map((n) => (
                  <p
                    key={n}
                    className="my-3 flex items-start gap-2 rounded-lg bg-muted/50 px-3.5 py-2.5 text-[0.8125rem] leading-relaxed text-muted-foreground"
                  >
                    <ScaleIcon
                      className="mt-0.5 size-3.5 shrink-0 text-faint"
                      aria-hidden
                    />
                    {n}
                  </p>
                ))}
              </div>
            </ScrollArea>
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function CardSkeleton() {
  return (
    <div className="surface flex flex-col gap-4 p-5" aria-hidden>
      <div className="flex items-center gap-3">
        <Skeleton className="size-10 rounded-[0.625rem]" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-16" />
        </div>
      </div>
      <div className="flex items-end justify-between">
        <Skeleton className="h-8 w-28" />
        <Skeleton className="h-4 w-24" />
      </div>
    </div>
  )
}

const GRID = "grid gap-4 sm:grid-cols-2 xl:grid-cols-3"

function PositionsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only">Reading your agent’s positions…</span>
      <div className="grid gap-4 sm:grid-cols-3" aria-hidden>
        {[0, 1, 2].map((i) => (
          <div key={i} className="surface flex flex-col gap-3 p-5">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-7 w-24" />
          </div>
        ))}
      </div>
      <div className={GRID}>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <CardSkeleton key={i} />
        ))}
      </div>
    </div>
  )
}

/** Order: apps with positions first, highest value first; then the rest, problems before unavailable. */
function compareApps(a: AppPositions, b: AppPositions): number {
  const ha = a.state === "ok" && positionCount(a) > 0
  const hb = b.state === "ok" && positionCount(b) > 0
  if (ha !== hb) return ha ? -1 : 1
  if (ha && hb) return totalUsd([b]).usd - totalUsd([a]).usd
  const rest = (x: AppPositions) =>
    x.state === "ok" ? 0 : x.state === "error" ? 1 : x.reason === "soon" ? 3 : 2
  return rest(a) - rest(b)
}

function Positions() {
  const t = useTyphoon()
  const s = t.session
  const agent = t.vaultLabel
  const { read, reload, reading } = usePositions()
  const [openId, setOpenId] = React.useState<DefiApp["id"] | undefined>(
    undefined
  )
  const [panelOpen, setPanelOpen] = React.useState(false)

  if (s.viewingKey === undefined)
    return (
      <Neutral
        icon={LockKeyholeIcon}
        title="Hidden for now"
        text={
          "Open your agents once with your wallet to see " +
          agent +
          "’s positions. It’s free and sends nothing."
        }
        action={
          <Button
            size="sm"
            variant="outline"
            onClick={() => void t.loadAgent()}
            disabled={t.busy.details}
          >
            {t.busy.details ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <LockKeyholeIcon data-icon="inline-start" />
            )}
            Show positions
          </Button>
        }
      />
    )
  if (read.state === "loading") return <PositionsSkeleton />

  const apps = [...read.apps].sort(compareApps)
  const total = totalUsd(apps)
  const open = apps.reduce((n, a) => n + positionCount(a), 0)
  const inUse = apps.filter((a) => positionCount(a) > 0).length
  const live = apps.filter((a) => a.reason !== "soon")
  const failed = apps.some((a) => a.state === "error")
  const allFailed = live.every((a) => a.state !== "ok")
  const anyRead = apps.some((a) => a.state !== "unavailable")
  const panelResult = openId ? apps.find((a) => a.id === openId) : undefined
  const panelApp = openId ? DEFI_APPS.find((x) => x.id === openId) : undefined

  return (
    <div className="flex flex-col gap-6">
      <div className="-mt-2 flex justify-end">
        <Button size="sm" variant="outline" onClick={reload} disabled={reading}>
          {reading ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <RefreshCwIcon data-icon="inline-start" />
          )}
          {reading ? "Updating…" : "Refresh"}
        </Button>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          icon={WalletCardsIcon}
          tone="brand"
          label="Total value in DeFi"
          value={
            open === 0
              ? failed
                ? "—"
                : usd(0)
              : total.unpriced === open
                ? "—"
                : usd(total.usd)
          }
          hint={
            failed
              ? "Some apps couldn’t be read right now, so this total may be missing them."
              : total.unpriced > 0 && total.unpriced < open
                ? "Some positions have no dollar price yet, so they’re left out of this total."
                : open > 0 && total.unpriced === open
                  ? "These positions have no dollar price yet. Their amounts are shown below."
                  : "What " + agent + " holds in DeFi apps, minus what it owes."
          }
        />
        <StatCard
          icon={LayersIcon}
          label="Open positions"
          value={open}
          hint={
            open
              ? "Amounts update each time you open this page."
              : "Nothing open yet"
          }
        />
        <StatCard
          icon={GlobeIcon}
          label="Apps in use"
          value={inUse + " of " + live.length}
          hint="Only you and your agent can see these positions."
        />
      </div>
      {allFailed && anyRead && (
        <Neutral
          icon={CircleAlertIcon}
          title="We couldn’t read the positions right now"
          text="Check your connection, then try again. Your money is not affected."
          action={
            <Button size="sm" variant="outline" onClick={reload}>
              <RefreshCwIcon data-icon="inline-start" />
              Try again
            </Button>
          }
        />
      )}
      <div className={GRID}>
        {apps.map((a) => {
          const app = DEFI_APPS.find((x) => x.id === a.id)!
          return (
            <AppCard
              key={a.id}
              app={app}
              result={a}
              onRetry={reload}
              onOpen={() => {
                setOpenId(a.id)
                setPanelOpen(true)
              }}
            />
          )
        })}
      </div>
      <PositionsPanel
        open={panelOpen}
        onOpenChange={setPanelOpen}
        app={panelApp}
        result={panelResult}
        onRefresh={reload}
        reading={reading}
      />
    </div>
  )
}

export function PositionsPage() {
  const t = useTyphoon()
  const named = t.connected && t.session.vault !== undefined
  return (
    <div className="flex flex-col">
      <PageHeader
        title={named ? t.vaultLabel + "’s DeFi positions" : "DeFi positions"}
        description="Where your agent’s money is working in DeFi apps: lending, staking, yield, loans, options and more. Swaps don’t leave a position, so they show in the history instead."
      />
      <RequireVault>
        <Positions />
      </RequireVault>
    </div>
  )
}
