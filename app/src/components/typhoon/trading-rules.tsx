// The Guardrails page's Trading tab: the owner's trading rules for an agent that trades. Plain words
// here; what each rule does inside the proof is in docs/TRADING.md.

import { type ReactNode, useEffect, useState } from "react"
import { CandlestickChartIcon, CheckIcon, LockKeyholeIcon, TriangleAlertIcon, XIcon } from "lucide-react"
import { MAX_POSITIONS, MAX_TRADING_TOKENS } from "../../lib/typhoon/core/index.ts"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { AddToken } from "@/components/typhoon/add-token"
import { Section } from "@/components/typhoon/layout"
import { BNB_TOKENS, findKnownToken, isQuoteToken, quoteToken, tradingTokens } from "@/lib/typhoon/networks"
import { isBnb } from "@/lib/network-choice"
import { type Draft } from "@/lib/typhoon/guardrails"
import { networkProtocols } from "@/lib/typhoon/networks"
import { useTyphoon } from "@/lib/typhoon/store"
import { defaultTradingDraft, type TradingDraft } from "@/lib/typhoon/trading"
import { loadTradingDefaults, manualDefaults, selectTokenList, type TokenDefaults } from "@/lib/typhoon/trading-defaults"

/** On BNB Chain testnet the agent starts with the two tokens that have a real market behind them. */
const bnbDefaults: TokenDefaults = {
  ...manualDefaults,
  allow: BNB_TOKENS.filter((k) => k.symbol === "BTC" || k.symbol === "ETH").map((k) => `0x${k.address.toString(16)}`),
}

type Key = { [K in keyof TradingDraft]-?: TradingDraft[K] extends string ? K : never }[keyof TradingDraft]
type Flag = { [K in keyof TradingDraft]-?: TradingDraft[K] extends boolean ? K : never }[keyof TradingDraft]

/** A number the owner types, with its unit before ($) or after (%, hours…). */
function Num({
  k,
  label,
  help,
  before,
  after,
  placeholder,
}: {
  k: Key
  label: string
  help: ReactNode
  before?: string
  after?: string
  placeholder?: string
}) {
  const t = useTyphoon()
  const value = (t.session.draft.trading?.[k] as string | undefined) ?? ""
  const bad = value.trim() !== "" && !/^\$?\d*\.?\d*%?$/.test(value.trim())
  const id = `trading-${k}`
  return (
    <Field data-invalid={bad ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup className="sm:w-56">
        {before && (
          <InputGroupAddon>
            <InputGroupText>{before}</InputGroupText>
          </InputGroupAddon>
        )}
        <InputGroupInput
          id={id}
          name={id}
          value={value}
          placeholder={placeholder ?? "Off"}
          inputMode="decimal"
          autoComplete="off"
          aria-invalid={bad ? true : undefined}
          onChange={(e) =>
            t.updateDraft((x) => {
              if (x.trading) (x.trading[k] as string) = e.target.value
            })
          }
        />
        {after && (
          <InputGroupAddon align="inline-end">
            <InputGroupText>{after}</InputGroupText>
          </InputGroupAddon>
        )}
      </InputGroup>
      <FieldDescription>{bad ? "Enter a number, like 12.5, or leave it empty to turn this off." : help}</FieldDescription>
    </Field>
  )
}

/** An on/off rule. */
function Toggle({ k, label, help }: { k: Flag; label: string; help: ReactNode }) {
  const t = useTyphoon()
  const id = `trading-${k}`
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <FieldDescription>{help}</FieldDescription>
      </FieldContent>
      <Switch
        id={id}
        checked={Boolean(t.session.draft.trading?.[k])}
        onCheckedChange={(v) =>
          t.updateDraft((x) => {
            if (x.trading) x.trading[k] = v
          })
        }
      />
    </Field>
  )
}

const Pair = ({ children }: { children: ReactNode }) => (
  <div className="grid gap-5 sm:grid-cols-2">{children}</div>
)

/** Turns trading on with the suggested rules, and lets the agent use a swap app if it can't yet. */
function turnOnTrading(x: Draft, swaps: string[], defaults: TokenDefaults): void {
  x.trading = { ...defaultTradingDraft(), tokens: [...defaults.allow] }
  const allowed = (p: string) => x.protocols.some((q) => BigInt(q) === BigInt(p))
  if (swaps.length && !swaps.some(allowed)) x.protocols.push(swaps[0])
}

function TokenList({ defaults }: { defaults?: TokenDefaults }) {
  const t = useTyphoon()
  const tr = t.session.draft.trading!
  const who = t.vaultLabel
  const tokens = tr.tokens.filter((a) => a.trim())
  const quote = quoteToken(t.settings.chainId, t.settings.registry)
  const quoteSymbol =
    (quote !== undefined && findKnownToken(t.settings.chainId, t.settings.registry, `0x${quote.toString(16)}`)?.symbol) || "USDC"
  const allow = tr.list === "allow"
  const suggested = defaults?.[tr.list]
  const usingDefaults = suggested && tokens.length === suggested.length &&
    suggested.every((a) => tokens.some((b) => same(b, BigInt(a))))
  function same(a: string, b: bigint) {
    try {
      return BigInt(a.trim()) === b
    } catch {
      return false
    }
  }
  return (
    <FieldGroup>
      <Field>
        <FieldLabel id="trading-list-label">What {who} may buy</FieldLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          value={tr.list}
          aria-labelledby="trading-list-label"
          onValueChange={(v) => {
            if (v === "allow" || v === "block") {
              t.updateDraft((x) => selectTokenList(x.trading!, v, defaults ?? manualDefaults))
            }
          }}
          className="grid w-full grid-cols-1 @[22rem]/field-group:flex @[22rem]/field-group:justify-start"
        >
          {(["allow", "block"] as const).map((mode) => (
            <ToggleGroupItem key={mode} value={mode}
              disabled={!defaults && !tr.otherTokens && mode !== tr.list}
              className="h-9 px-3 text-[0.8125rem] data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
              {tr.list === mode && <CheckIcon className="size-3.5" />}
              {mode === "allow" ? "Only these tokens" : "Any token except these"}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <FieldDescription aria-live="polite">
          {allow
            ? tokens.length
              ? `${who} pays with ${quoteSymbol} and can buy only the tokens listed here.`
              : `Add a token ${who} can buy before saving. ${quoteSymbol} is the payment token.`
            : tokens.length
              ? `${who} can buy any token Typhoon can price except the ones listed here.`
              : `No tokens are blocked. ${who} can buy any token Typhoon can price.`}
        </FieldDescription>
        {(tokens.length > 0 || (allow && quote !== undefined)) && (
          <ul className="flex flex-wrap gap-2 pt-1" aria-label={allow ? "Trading tokens" : "Blocked tokens"}>
            {allow && quote !== undefined && (
              <li className="flex items-center gap-1.5 rounded-lg border border-dashed border-input px-2.5 py-1 text-sm">
                <LockKeyholeIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span className="font-medium">{quoteSymbol}</span>
                <span className="text-xs text-muted-foreground">Payment</span>
              </li>
            )}
            {tokens.map((a) => (
              <li key={a} className="flex items-center rounded-lg border bg-muted/50 pl-2.5 text-sm">
                <span className="font-medium">{t.tokenName(a)}</span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Remove ${t.tokenName(a)}`}
                  onClick={() => t.updateDraft((x) => void (x.trading!.tokens = x.trading!.tokens.filter((b) => b !== a)))}
                >
                  <XIcon className="size-3.5 text-muted-foreground" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {!defaults ? (
          <FieldDescription role="status">Checking 24h trading volume…</FieldDescription>
        ) : defaults.source !== "manual" && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span>
              Defaults use the {allow ? "highest" : "lowest"} 24h trading volume on Starknet · AVNU
              {defaults.source === "snapshot" && " · Dec 23, 2026 snapshot"}
            </span>
            {!usingDefaults && (
              <Button variant="link" type="button" size="xs" className="px-0 underline"
                onClick={() => t.updateDraft((x) => void (x.trading!.tokens = [...defaults[tr.list]]))}>
                Restore defaults
              </Button>
            )}
          </div>
        )}
      </Field>
      <AddToken
        id="trading-add-token"
        who={who}
        used={(address) => tokens.some((a) => same(a, address))}
        disabled={tokens.length >= MAX_TRADING_TOKENS}
        fullHint={`The list holds up to ${MAX_TRADING_TOKENS}\u00a0tokens.`}
        tokens={tradingTokens(t.settings.chainId, t.settings.registry)}
        excluded={{
          is: (address) => isQuoteToken(t.settings.chainId, t.settings.registry, address),
          hint: `${quoteSymbol} is what it pays with and sells back to, so it can’t be on this list.`,
        }}
        onAdd={(token) => {
          if (isQuoteToken(t.settings.chainId, t.settings.registry, token)) return
          t.updateDraft((x) => void x.trading!.tokens.push(token))
        }}
      />
    </FieldGroup>
  )
}

/**
 * The Trading tab. Off: one switch. On: the rules, grouped as the owner thinks of them (what it buys,
 * when it asks, how much, when it must stop, when it must sell).
 */
export function TradingRulesTab() {
  const t = useTyphoon()
  const d = t.session.draft
  const tr = d.trading
  const who = t.vaultLabel
  const mainnet = t.settings.chainId === "SN_MAIN"
  const bnb = isBnb(t.settings.chainId)
  const [ranking, setRanking] = useState<TokenDefaults>()
  useEffect(() => {
    if (!mainnet) return
    const controller = new AbortController()
    void loadTradingDefaults(controller.signal).then((result) => {
      if (!controller.signal.aborted) setRanking(result)
    })
    return () => controller.abort()
  }, [mainnet])
  const defaults = mainnet ? ranking : bnb ? bnbDefaults : manualDefaults
  const swaps = networkProtocols(t.settings.chainId, t.settings.registry)
    .available.filter((p) => p.id === "avnu" || p.id === "ekubo")
    .map((p) => `0x${p.adapter.toString(16)}`)
  const others = d.protocols.filter((p) => !swaps.some((s) => BigInt(s) === BigInt(p))).length
  return (
    <>
      <Section
        id="trading"
        title="Trading"
        description={`Let ${who} buy and sell tokens for you, inside rules it can’t break. Every trade is checked against them in its proof, so a mistake or a tricked agent still can’t go past them.`}
      >
        <FieldGroup>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="trading-on">Let {who} trade</FieldLabel>
              <FieldDescription>
                It buys tokens with USDC and sells them back to USDC, {bnb ? "on PancakeSwap." : "through a swap app you allow."}
              </FieldDescription>
            </FieldContent>
            <Switch
              id="trading-on"
              checked={Boolean(tr)}
              disabled={!tr && !defaults}
              onCheckedChange={(on) => {
                if (!on) t.updateDraft((x) => void delete x.trading)
                else if (defaults) t.updateDraft((x) => turnOnTrading(x, swaps, defaults))
              }}
            />
          </Field>
          {!tr && !defaults && <FieldDescription role="status">Checking 24h trading volume…</FieldDescription>}
          {tr && others > 0 && (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                While trading is on, {who} can use apps only to buy and sell against USDC: staking and lending
                are refused.
              </AlertDescription>
            </Alert>
          )}
          {!tr && (
            <p className="flex gap-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
              <CandlestickChartIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
              Turned on, {who} asks you before every buy until you let it buy on its own. You can follow its
              trades and stop it on the Trading page.
            </p>
          )}
        </FieldGroup>
      </Section>
      {tr && (
        <>
          <Section id="trading-tokens" title="Tokens">
            <TokenList defaults={defaults} />
          </Section>
          <Section
            id="trading-approval"
            title="Your OK"
            description={`When a buy needs your OK, ${who} sends you a link. Open it and tap Approve: it works once, for that token, up to the amount shown. Sales never need it.`}
          >
            <FieldGroup>
              <Field>
                <FieldLabel id="trading-mode-label">How {who} buys</FieldLabel>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  value={tr.mode}
                  aria-labelledby="trading-mode-label"
                  onValueChange={(v) => v && t.updateDraft((x) => void (x.trading!.mode = v as TradingDraft["mode"]))}
                  className="flex flex-wrap justify-start"
                >
                  <ToggleGroupItem value="ask" className="px-3 text-[0.8125rem]">
                    Ask me for every buy
                  </ToggleGroupItem>
                  <ToggleGroupItem value="auto-up-to" className="px-3 text-[0.8125rem]">
                    On its own up to…
                  </ToggleGroupItem>
                </ToggleGroup>
                <FieldDescription>
                  {tr.mode === "ask"
                    ? "It sends you a link for each buy and buys only after you approve it."
                    : "It buys on its own up to the amount below, within every other rule, and asks you above it."}
                </FieldDescription>
              </Field>
              {tr.mode === "auto-up-to" && (
                <Num k="autoUpTo" label="Without asking, up to" before="$" placeholder="50" help="Per buy. Above this, it asks you first." />
              )}
              <Toggle
                k="onlyTrade"
                label="Trading only"
                help={`${who} can’t pay anyone, withdraw or send funds anywhere: it can only buy and sell. To take money out, turn this off, then ask it to send the money to you.`}
              />
              <Num
                k="coolOffHours"
                label="Looser changes wait"
                after="hours"
                placeholder="12"
                help="When you loosen a rule (more money, bigger buys, buying on its own), it applies only after this wait. Tighter changes apply at once. 12 to 24 hours is usual."
              />
            </FieldGroup>
          </Section>
          <Section
            id="trading-size"
            title="Money and size"
            description={`How much ${who} trades with, and how big each position can be.`}
          >
            <FieldGroup>
              <Num k="bank" label="Money it trades with" before="$" placeholder="1000" help="Its open positions never cost more than this together." />
              <Pair>
                <Num k="sizeUsd" label="Most per position" before="$" help="A fixed amount." />
                <Num k="sizePercent" label="Most per position" after="% of the money" help="2% is usual." />
              </Pair>
              <Pair>
                <Num
                  k="riskPercent"
                  label="Most it can lose per position"
                  after="% of the money"
                  help="If the stop is hit. Sets the size from how far the stop is (needs a stop below)."
                />
                <Num k="exposurePercent" label="Most in positions" after="% of the money" help="Of what it has now, gains and losses counted." />
              </Pair>
              <Toggle
                k="winsGrow"
                label="Let gains grow the size"
                help="Off: sizes stay based on the money above, even after gains. On: they grow with the gains."
              />
              <Pair>
                <Num k="maxPositions" label="Most open positions" placeholder="3" help={`1 to ${MAX_POSITIONS}.`} />
                <Num
                  k="slippagePercent"
                  label="Price protection"
                  after="%"
                  placeholder="3"
                  help="A trade at a price worse than the market by more than this is refused."
                />
              </Pair>
              <Toggle
                k="noAdds"
                label="One buy per position"
                help="It never adds to a position it holds. (Adding to a losing position is never allowed.)"
              />
            </FieldGroup>
          </Section>
          <Section
            id="trading-losses"
            title="When it must stop buying"
            description={`${who} can always sell. These only stop new buys; some can be passed with your OK.`}
          >
            <FieldGroup>
              <Pair>
                <Num k="dayLossUsd" label="Most it can lose in a day" before="$" help="Fees and open losses count. Then it asks you before buying." />
                <Num k="dayLossPercent" label="Most it can lose in a day" after="%" help="Of the money it has at the start of the day." />
              </Pair>
              <Num k="dayStartHour" label="Its day starts at" after="h UTC" placeholder="0" help="The hour, in UTC, when the daily limit starts over." />
              <Pair>
                <Num k="streakLosses" label="Losing sales in a row" placeholder="3" help="After this many, it pauses." />
                <Num k="streakPauseMinutes" label="Pause" after="minutes" placeholder="30" help="No buys without your OK during the pause." />
              </Pair>
              <Num
                k="reentryMinutes"
                label="Wait before buying a token again"
                after="minutes"
                placeholder="30"
                help="After selling it at a loss. Your OK lets a buy through sooner."
              />
              <Toggle k="reentryNextDay" label="Or wait until the next day" help="After a losing sale, that token waits until its day starts over." />
              <Num
                k="drawdownPercent"
                label="Stop buying when down"
                after="% from its high"
                placeholder="15"
                help="No more buys until you restart it on the Trading page (the restart waits your looser-change wait)."
              />
              <Pair>
                <Num k="latePercent" label="Don’t chase a jump" after="% in an hour" help="No buy after the price rose more than this in the last hour." />
                <Num k="minLiquidityUsd" label="Smallest market" before="$" help="No buy where the token’s market holds less than this." />
              </Pair>
            </FieldGroup>
          </Section>
          <Section
            id="trading-stops"
            title="When it must sell"
            description={`When one of these is hit, ${who} must sell that position before doing anything else. Stops only ever move up.`}
          >
            <FieldGroup>
              <Pair>
                <Num k="stopPercent" label="Stop" after="% below the buy" placeholder="8" help="Sell if the price falls this far below where it bought." />
                <Num k="stopRange" label="Or a stop" after="× the daily range" help="Below the buy, by the price’s usual daily swing. With both set, the one closer to the buy price applies." />
              </Pair>
              <Num k="breakevenPercent" label="Protect the buy price" after="% up" placeholder="10" help="Once up this much, the stop moves up to the buy price." />
              <Pair>
                <Num k="trailStartPercent" label="Trailing stop starts" after="% up" placeholder="20" help="Once up this much, the stop follows the price." />
                <Num k="trailPercent" label="Trailing stop" after="% below the high" placeholder="10" help="How far below the highest price it follows." />
              </Pair>
              <Pair>
                <Num k="timeStopHours" label="Time stop" after="hours" help="Sell after this long unless it is up enough (next)." />
                <Num k="timeStopGainPercent" label="Up enough to keep" after="%" help="For the time stop." />
              </Pair>
              <Pair>
                <Num k="flatHours" label="Sell if flat after" after="hours" help="When the price barely moved since the buy." />
                <Num k="flatBandPercent" label="Barely moved" after="%" help="Within this much of the buy price." />
              </Pair>
              <Pair>
                <Num k="maxHoldDays" label="Longest hold" after="days" placeholder="5" help="Sell any position held this long." />
                <Num k="drainPercent" label="Sell if the market drains" after="%" help="When the token’s market lost this much since the buy." />
              </Pair>
            </FieldGroup>
          </Section>
        </>
      )}
    </>
  )
}
