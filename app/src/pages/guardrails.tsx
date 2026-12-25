import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ArrowLeftRightIcon,
  BlocksIcon,
  CandlestickChartIcon,
  CircleDollarSignIcon,
  CreditCardIcon,
  ShoppingBagIcon,
  ClipboardPasteIcon,
  ClockIcon,
  EyeOffIcon,
  LockKeyholeIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import {
  BRIDGE_STEP_NOTE,
  ID_CHECK_NOTE,
  MAINNET,
  MAX_RECIPIENTS,
  MAX_TOKEN_RULES,
  VESU_MARKETS,
  serviceByKind,
  type ServiceMode,
} from "../lib/typhoon/core/index.ts"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { ADDRESS_TO_LOOK_UP, AddToken } from "@/components/typhoon/add-token"
import { RequireVault } from "@/components/typhoon/gate"
import { HumanStepNote, IdCheckBadge, IdCheckCallout } from "@/components/typhoon/id-check-callout"
import { TradingRulesTab } from "@/components/typhoon/trading-rules"
import { DeliveryAddressFields } from "@/components/typhoon/delivery-address-fields"
import { CipherTexture } from "@/components/typhoon/cipher-texture"
import { Ledger, PageHeader, Panel, Section } from "@/components/typhoon/layout"
import { StatusAlert } from "@/components/typhoon/status-alert"
import { hex } from "@/lib/typhoon/format"
import {
  perPeriod,
  periodLength,
  maxPerPayment,
  maxPerPeriod,
  hasUsdcDraft,
  WINDOW_PRESETS,
  type Draft,
  type RuleDraft,
  nameTooLong,
  REAL_WORLD_SERVICES,
  autoModeMissing,
  serviceDraft,
  turnOffService,
  turnOnService,
  type ServiceDraft,
  usdcRule,
} from "@/lib/typhoon/guardrails"
import { describeDraft } from "@/lib/typhoon/describe"
import {
  bridgeOutAdapter,
  knownTokens,
  networkProtocols,
  protocolName,
} from "@/lib/typhoon/networks"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import {
  type GuardrailsTab,
  guardrailsHash,
  parseGuardrailsTab,
} from "@/lib/router"
import { cn } from "@/lib/utils"

/** True on BNB Chain testnet, where dollar limits, withdrawals, apps, purchases and trading are coming soon. */
function useBnb(): boolean {
  return isBnb(useTyphoon().settings.chainId)
}
/** The BNB derive's calldata must stay under 8 KB: about 80 listed wallets (EVM-next/README.md). */
const BNB_MAX_RECIPIENTS = 80

/** A section BNB Chain testnet doesn't have yet. */
function SoonOnBnb({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <Section id={id} title={title} actions={<Badge variant="secondary">Coming soon</Badge>}>
      <p className="text-sm leading-relaxed text-muted-foreground">{children}</p>
    </Section>
  )
}

/** Limits for every token at once, in dollars: the default way to cap an agent. */
function AllTokenLimits() {
  const t = useTyphoon()
  const d = t.session.draft
  const who = t.vaultLabel
  const bnb = useBnb()
  const field = (
    id: string,
    label: string,
    value: string | undefined,
    onChange: (v: string) => void
  ) => (
    <Field>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupAddon>
          <InputGroupText>$</InputGroupText>
        </InputGroupAddon>
        <InputGroupInput
          id={id}
          name={id}
          value={value ?? ""}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          onChange={(e) => onChange(e.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText>USD</InputGroupText>
        </InputGroupAddon>
      </InputGroup>
    </Field>
  )
  if (bnb)
    return (
      <SoonOnBnb id="limits" title="Spending limit in dollars">
        Limits in dollars need Typhoon’s price feeds, which come to BNB Chain next. Until then, give {who} a limit
        for WBNB below.
      </SoonOnBnb>
    )
  return (
    <Section
      id="limits"
      title="Spending limit in dollars"
      description={`Covers every token ${who} holds, counted at its price when ${who} pays and added up ${perPeriod(d.window)}. A token Typhoon can’t price needs its own limit below. Leave both empty to allow only the tokens you add.`}
    >
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        {field("usdc-tx", "Max per payment", d.usdcPerTx, (v) =>
          t.updateDraft((x) => void (x.usdcPerTx = v))
        )}
        {field(
          "usdc-win",
          `Max ${perPeriod(d.window)}`,
          d.usdcPerWindow,
          (v) => t.updateDraft((x) => void (x.usdcPerWindow = v))
        )}
      </FieldGroup>
    </Section>
  )
}

function TokenRules() {
  const t = useTyphoon()
  const d = t.session.draft
  const set = (i: number, field: keyof RuleDraft, value: string) =>
    t.updateDraft((x) => void (x.rules[i][field] = value))
  const known = knownTokens(t.settings.chainId, t.settings.registry)
  const sameToken = (a: string, b: bigint) => {
    try {
      return BigInt(a.trim()) === b
    } catch {
      return false
    }
  }
  const addToken = (token: string) =>
    t.updateDraft((x) => {
      if (x.rules.length >= MAX_TOKEN_RULES) return
      if (x.rules.some((r) => r.token && sameToken(r.token, BigInt(token))))
        return
      x.rules.push({ token, perTx: "", perWindow: "" })
    })
  const atMax = d.rules.length >= MAX_TOKEN_RULES
  const who = t.vaultLabel
  return (
    <Section
      id="token-limits"
      title="Limits for specific tokens"
      actions={<Badge variant="outline">Optional</Badge>}
      description={`A limit counted in the token itself. It replaces the dollar limit for that token. Up to ${MAX_TOKEN_RULES}\u00a0tokens.`}
    >
      <div className="flex flex-col">
        {d.rules.map((r, i) => {
          const k = known.find((kt) => sameToken(r.token, kt.address))
          const custom = known.length === 0 || !k
          const l =
            custom && ADDRESS_TO_LOOK_UP.test(r.token.trim())
              ? t.tokenLookup(r.token)
              : undefined
          const symbol = k?.symbol ?? (l?.state === "ok" ? l.symbol : undefined)
          return (
            <div
              key={i}
              className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4 not-first:mt-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-baseline gap-2 text-sm">
                  <span className="font-semibold">{symbol ?? "Another token"}</span>
                  {k?.name && <span className="truncate text-muted-foreground">{k.name}</span>}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Stop ${who} spending ${symbol ?? "this token"}`}
                      onClick={() =>
                        t.updateDraft((x) => void x.rules.splice(i, 1))
                      }
                    >
                      <Trash2Icon />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    Remove {symbol ?? "this token"}
                  </TooltipContent>
                </Tooltip>
              </div>
              <FieldGroup className="grid gap-4 sm:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor={`tx-${i}`}>
                    {maxPerPayment(symbol)}
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      id={`tx-${i}`}
                      name={`tx-${i}`}
                      value={r.perTx}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      onChange={(e) => set(i, "perTx", e.target.value)}
                    />
                  </InputGroup>
                </Field>
                <Field>
                  <FieldLabel htmlFor={`win-${i}`}>
                    {maxPerPeriod(d.window, symbol)}
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupInput
                      id={`win-${i}`}
                      name={`win-${i}`}
                      value={r.perWindow}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="0"
                      onChange={(e) => set(i, "perWindow", e.target.value)}
                    />
                  </InputGroup>
                </Field>
              </FieldGroup>
            </div>
          )
        })}
        {d.rules.length === 0 && !hasUsdcDraft(d) && (
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              No limits yet, so {who} can’t spend anything. Add a dollar
              limit above, or a token below.
            </AlertDescription>
          </Alert>
        )}
      </div>
      <AddToken
        who={who}
        disabled={atMax}
        used={(address) =>
          d.rules.some((r) => r.token && sameToken(r.token, address))
        }
        onAdd={addToken}
      />
    </Section>
  )
}

function WindowAndRate() {
  const t = useTyphoon()
  const d = t.session.draft
  const who = t.vaultLabel
  const preset = WINDOW_PRESETS.find(([, b]) => b.toString() === d.window)
  const per = perPeriod(d.window)
  const length = periodLength(d.window)
  return (
    <Section
      id="window"
      title="Timing"
      description={`Limits reset ${length}. You can also choose when ${who} stops paying altogether.`}
    >
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="window-length">Limits reset</FieldLabel>
          <Select
            value={d.window}
            onValueChange={(v) => t.updateDraft((x) => void (x.window = v))}
          >
            <SelectTrigger id="window-length" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {WINDOW_PRESETS.map(([name, b]) => (
                  <SelectItem key={name} value={b.toString()}>
                    {periodLength(b.toString())}
                  </SelectItem>
                ))}
                {!preset && <SelectItem value={d.window}>{length}</SelectItem>}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="maxTxs">Max payments {per}</FieldLabel>
          <Input
            id="maxTxs"
            name="maxTxs"
            value={d.maxTxs}
            inputMode="numeric"
            autoComplete="off"
            onChange={(e) =>
              t.updateDraft((x) => void (x.maxTxs = e.target.value))
            }
          />
          <FieldDescription>0 means no limit on the number of payments.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel id="expiry-label">End date</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            spacing={0}
            aria-labelledby="expiry-label"
            value={d.expiry}
            onValueChange={(v) =>
              v && t.updateDraft((x) => void (x.expiry = v as "days" | "never"))
            }
          >
            <ToggleGroupItem value="days" className="px-3">After a set time</ToggleGroupItem>
            <ToggleGroupItem value="never" className="px-3">Never</ToggleGroupItem>
          </ToggleGroup>
        </Field>
        {d.expiry === "days" && (
          <Field>
            <FieldLabel htmlFor="expiryDays">Stops paying after</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="expiryDays"
                name="expiryDays"
                value={d.expiryDays}
                inputMode="numeric"
                autoComplete="off"
                onChange={(e) =>
                  t.updateDraft((x) => void (x.expiryDays = e.target.value))
                }
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>days</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
        )}
      </FieldGroup>
    </Section>
  )
}

/**
 * Addresses in pasted text, in order, without repeats, each with the name on its line when the
 * line holds one address ("John 0x…", "0x…, John").
 */
function addressesIn(text: string): { address: string; name: string }[] {
  const out: { address: string; name: string }[] = []
  // Whole hex words only, below 2^251 (a Starknet address); anything longer is not an address.
  const hex = /0x[0-9a-fA-F]{1,64}(?![0-9a-zA-Z])/g
  for (const line of text.split(/\r?\n/)) {
    const found = [...line.matchAll(hex)]
    const name =
      found.length === 1 ? line.replace(found[0][0], " ").replace(/[\s,;:|=\t-]+/g, " ").trim() : ""
    for (const m of found) {
      const n = BigInt(m[0])
      if (n === 0n || n >= 2n ** 251n) continue
      const address = `0x${n.toString(16)}`
      if (!out.some((o) => o.address === address)) out.push({ address, name: nameTooLong(name) ? "" : name })
    }
  }
  return out
}

function Recipients() {
  const t = useTyphoon()
  const d = t.session.draft
  const [bulk, setBulk] = useState<string | null>(null)
  const listed = d.recipients.filter((r) => r.trim() !== "")
  const known = new Set(listed.flatMap((r) => (/^0x[0-9a-fA-F]{1,64}$/.test(r.trim()) ? [BigInt(r.trim())] : [])))
  const pasted = bulk === null ? [] : addressesIn(bulk).filter((a) => !known.has(BigInt(a.address)))
  const bnb = useBnb()
  const most = bnb ? BNB_MAX_RECIPIENTS : MAX_RECIPIENTS
  const room = most - listed.length
  const names = d.recipientNames ?? []
  const limits = d.recipientLimits ?? []
  const addPasted = () => {
    const take = pasted.slice(0, room)
    t.updateDraft((x) => {
      const kept = x.recipients.flatMap((r, i) =>
        r.trim() !== "" ? [{ r, n: x.recipientNames?.[i] ?? "", l: x.recipientLimits?.[i] ?? "" }] : []
      )
      x.recipients = [...kept.map((k) => k.r), ...take.map((p) => p.address)]
      x.recipientNames = [...kept.map((k) => k.n), ...take.map((p) => p.name)]
      x.recipientLimits = [...kept.map((k) => k.l), ...take.map(() => "")]
      if (!x.recipients.length) {
        x.recipients.push("")
        x.recipientNames.push("")
        x.recipientLimits.push("")
      }
    })
    setBulk(null)
  }
  /** Sets one wallet's name or limit, keeping both lists as long as the address list. */
  const setRow = (i: number, key: "recipientNames" | "recipientLimits", value: string) =>
    t.updateDraft((x) => {
      const list = x.recipients.map((_, j) => x[key]?.[j] ?? "")
      list[i] = value
      x[key] = list
    })
  // Two wallets under one name (case ignored): the agent couldn't tell which one is meant.
  const nameCount = new Map<string, number>()
  for (const [i, n] of names.entries())
    if (n.trim() && d.recipients[i]?.trim()) nameCount.set(n.trim().toLowerCase(), (nameCount.get(n.trim().toLowerCase()) ?? 0) + 1)
  return (
    <Section
      id="recipients"
      title="Who it can pay"
      description={`Keep ${t.vaultLabel}’s payments to wallets you trust, and protect them against prompt injection.`}
    >
      <FieldGroup>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="allowlist" className="flex-wrap gap-x-2">
              Only pay wallets on my list
              <Badge variant="success">Protects against prompt injection</Badge>
            </FieldLabel>
            <FieldDescription>
              {d.enforceAllowlist
                ? `If hidden instructions in an email, website or post trick ${t.vaultLabel} into paying someone else (a prompt injection), the payment is refused. Only addresses on this list can receive money.`
                : `Off: ${t.vaultLabel} can pay ${bnb ? "anyone set up for private payments" : "any address in STRK20, and withdraw to any public address if withdrawals are on"}. If hidden instructions in an email or post trick ${t.vaultLabel}, it could pay the attacker, up to your limits. Turn this on to block that.`}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="allowlist"
            checked={d.enforceAllowlist}
            onCheckedChange={(v) =>
              t.updateDraft((x) => void (x.enforceAllowlist = v))
            }
          />
        </Field>
        {d.enforceAllowlist ? (
          <div className="flex flex-col gap-2">
            <p className="text-[0.8125rem] text-muted-foreground">
              Give a wallet a name and you can tell {t.vaultLabel} to pay it by name: “send {bnb ? "0.01 WBNB" : "20 USDC"} to John”.
              {!bnb && " Set a most per payment to cap what one payment to that wallet can be worth, in dollars."}
            </p>
            {d.recipients.map((r, i) => {
              const invalid = r.trim() !== "" && !/^0x[0-9a-fA-F]{1,64}$/.test(r.trim())
              const name = names[i] ?? ""
              const limit = limits[i] ?? ""
              const limitText = limit.trim().replace(/^\$/, "")
              const nameError = nameTooLong(name)
                ? "This name is too long."
                : (nameCount.get(name.trim().toLowerCase()) ?? 0) > 1
                  ? "Another wallet has this name."
                  : limitText !== "" && !(/^\d*\.?\d{0,6}$/.test(limitText) && Number(limitText) > 0)
                    ? "Enter a dollar amount above $0, like 20, or leave it empty."
                    : undefined
              return (
                <Field key={i} data-invalid={invalid || nameError ? true : undefined}>
                  <FieldLabel htmlFor={`recipient-${i}`} className="sr-only">
                    Wallet {i + 1}
                  </FieldLabel>
                  <div className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    id={`recipient-name-${i}`}
                    name={`recipient-name-${i}`}
                    aria-label={`Name of wallet ${i + 1}`}
                    className="sm:w-40"
                    value={name}
                    placeholder="Name (optional)"
                    autoComplete="off"
                    aria-invalid={nameError ? true : undefined}
                    aria-describedby={nameError ? `recipient-${i}-name-error` : undefined}
                    onChange={(e) => setRow(i, "recipientNames", e.target.value)}
                  />
                  <InputGroup className="min-w-0 flex-1">
                    <InputGroupAddon>
                      <InputGroupText className="w-7 justify-center font-mono text-xs">
                        {i + 1}
                      </InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id={`recipient-${i}`}
                      name={`recipient-${i}`}
                      className="font-mono text-xs"
                      value={r}
                      placeholder="0x… paste a wallet address"
                      autoComplete="off"
                      translate="no"
                      aria-invalid={invalid || undefined}
                      aria-describedby={invalid ? `recipient-${i}-error` : undefined}
                      spellCheck={false}
                      onChange={(e) => t.updateDraft((x) => void (x.recipients[i] = e.target.value))}
                    />
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        aria-label={`Remove wallet ${i + 1}`}
                        onClick={() =>
                          t.updateDraft((x) => {
                            x.recipients.splice(i, 1)
                            x.recipientNames?.splice(i, 1)
                            x.recipientLimits?.splice(i, 1)
                            if (!x.recipients.length) {
                              x.recipients.push("")
                              x.recipientNames = [""]
                              x.recipientLimits = [""]
                            }
                          })
                        }
                      >
                        <XIcon />
                      </InputGroupButton>
                    </InputGroupAddon>
                  </InputGroup>
                  {!bnb && <InputGroup className="sm:w-44">
                    <InputGroupAddon>
                      <InputGroupText>$</InputGroupText>
                    </InputGroupAddon>
                    <InputGroupInput
                      id={`recipient-limit-${i}`}
                      name={`recipient-limit-${i}`}
                      aria-label={`Most per payment to wallet ${i + 1}, in dollars`}
                      value={limit}
                      placeholder="Max per payment"
                      inputMode="decimal"
                      autoComplete="off"
                      onChange={(e) => setRow(i, "recipientLimits", e.target.value)}
                    />
                  </InputGroup>}
                  </div>
                  {invalid && (
                    <p id={`recipient-${i}-error`} className="text-[0.8125rem] text-destructive">
                      This isn’t a wallet address. Paste one that starts with 0x.
                    </p>
                  )}
                  {nameError && (
                    <p id={`recipient-${i}-name-error`} className="text-[0.8125rem] text-destructive">
                      {nameError}
                    </p>
                  )}
                </Field>
              )
            })}
            {bulk !== null && (
              <Field>
                <FieldLabel htmlFor="recipients-bulk">Paste addresses</FieldLabel>
                <Textarea
                  id="recipients-bulk"
                  name="recipients-bulk"
                  autoFocus
                  rows={5}
                  spellCheck={false}
                  autoComplete="off"
                  translate="no"
                  className="font-mono text-xs"
                  placeholder={"John 0x…\nAna 0x…"}
                  value={bulk}
                  onChange={(e) => setBulk(e.target.value)}
                />
                <FieldDescription>
                  {pasted.length === 0
                    ? "One per line, with a name before it if you like (John 0x…)."
                    : pasted.length > room
                      ? `${pasted.length} new addresses found. Only ${room} more fit (up to ${most}).`
                      : `${pasted.length} new ${pasted.length === 1 ? "address" : "addresses"} found.`}
                </FieldDescription>
                <div className="flex gap-2">
                  <Button size="sm" disabled={pasted.length === 0 || room <= 0} onClick={addPasted}>
                    Add {Math.min(pasted.length, Math.max(room, 0)) || ""} to the list
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setBulk(null)}>
                    Cancel
                  </Button>
                </div>
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={d.recipients.length >= most}
                onClick={() =>
                  t.updateDraft((x) => {
                    x.recipientNames = [...x.recipients.map((_, j) => x.recipientNames?.[j] ?? ""), ""]
                    x.recipientLimits = [...x.recipients.map((_, j) => x.recipientLimits?.[j] ?? ""), ""]
                    x.recipients.push("")
                  })
                }
              >
                <PlusIcon data-icon="inline-start" />
                Add wallet
              </Button>
              {bulk === null && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={listed.length >= most}
                  onClick={() => setBulk("")}
                >
                  <ClipboardPasteIcon data-icon="inline-start" />
                  Paste a list
                </Button>
              )}
              <span className="num text-xs text-muted-foreground">
                {listed.length} of {most}
              </span>
            </div>
          </div>
        ) : null}
        <Field orientation="horizontal">
          <FieldContent>
            <FieldLabel htmlFor="withdraw">
              Allow withdrawals{bnb && <Badge variant="secondary">Coming soon</Badge>}
            </FieldLabel>
            <FieldDescription>
              {bnb
                ? "Withdrawals to public BNB Chain addresses come next. Until then, your agent pays only privately."
                : "Lets it withdraw from STRK20 to public Starknet addresses. Withdrawals leave the private pool, so the address and amount are public. Still only addresses on your list if you keep one."}
            </FieldDescription>
          </FieldContent>
          <Switch
            id="withdraw"
            disabled={bnb}
            checked={!bnb && d.allowWithdraw}
            onCheckedChange={(v) =>
              t.updateDraft((x) => void (x.allowWithdraw = v))
            }
          />
        </Field>
      </FieldGroup>
    </Section>
  )
}

function Protocols({ onOpenLimits }: { onOpenLimits: () => void }) {
  const t = useTyphoon()
  const d = t.session.draft
  const [added, setAdded] = useState<string[]>([])
  const mainnet = t.settings.chainId === "SN_MAIN"
  const { available: known, unavailable } = networkProtocols(
    t.settings.chainId,
    t.settings.registry
  )
  const names = knownTokens(t.settings.chainId, t.settings.registry)
  const isOn = (adapter: bigint) =>
    d.protocols.some((p) => BigInt(p) === adapter)
  const toggle = (adapter: bigint, on: boolean) =>
    t.updateDraft((x) => {
      x.protocols = x.protocols.filter((p) => BigInt(p) !== adapter)
      if (on) x.protocols.push(hex(adapter))
    })
  const lists = (token: bigint) =>
    d.rules.some((r) => {
      try {
        return BigInt(r.token.trim() || "0") === token
      } catch {
        return false
      }
    })
  const addToken = (token: bigint, symbol = "token") => {
    t.updateDraft(
      (x) =>
        void x.rules.push({ token: hex(token), perTx: "0", perWindow: "0" })
    )
    setAdded((xs) => (xs.includes(symbol) ? xs : [...xs, symbol]))
  }
  const on = (id: string) => {
    const p = known.find((k) => k.id === id)
    return p !== undefined && isOn(p.adapter)
  }
  const listsXstrk = lists(MAINNET.XSTRK)
  // Lending gives back the market's receipt token, which the vault must list to receive it.
  const vesuToAdd =
    mainnet && on("vesu")
      ? VESU_MARKETS.filter((m) => lists(m.asset) && !lists(m.vToken))
      : []
  const bridgeOutBlocked =
    on("bridge-out") && (!d.allowWithdraw || !lists(MAINNET.USDC))
  // On a network with named tokens: the tokens each allowed protocol takes in or gives back must
  // have a rule, or be covered by the limits for all tokens (only if Typhoon can price them): the
  // registry refuses an interaction whose tokens are neither.
  const general = hasUsdcDraft(d)
  const missing = names.filter(
    (k) =>
      !lists(k.address) &&
      !(general && t.isPriced(k.address) === true) &&
      known.some((p) => isOn(p.adapter) && p.tokens.includes(k.address))
  )
  const full = d.rules.length >= MAX_TOKEN_RULES
  return (
    <Section
      id="swaps"
      title="Apps it can use"
      description={`Whatever ${t.vaultLabel} puts into an app counts toward its spending limit ${perPeriod(d.window)}.`}
    >
      {known.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No apps are available on this network yet.
        </p>
      ) : (
        <FieldGroup>
          {known.map((p) => (
            <Field key={p.id} orientation="horizontal">
              <FieldContent>
                <FieldLabel htmlFor={`protocol-${p.id}`}>{p.name}</FieldLabel>
                <FieldDescription>
                  {p.description[0].toUpperCase() +
                    p.description.slice(1).replace(/\.$/, "")}
                  .
                </FieldDescription>
              </FieldContent>
              <Switch
                id={`protocol-${p.id}`}
                checked={isOn(p.adapter)}
                onCheckedChange={(v) => toggle(p.adapter, v)}
              />
            </Field>
          ))}
          {unavailable.map((p) => (
            <Field key={p.id} orientation="horizontal" data-disabled="true">
              <FieldContent>
                <FieldLabel htmlFor={`protocol-${p.id}`}>{p.name}</FieldLabel>
                <FieldDescription>{p.note}.</FieldDescription>
              </FieldContent>
              <Switch id={`protocol-${p.id}`} checked={false} disabled />
            </Field>
          ))}
          {d.protocols.some((p) => BigInt(p) !== bridgeOutAdapter(t.settings.chainId)) && (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                {t.vaultLabel} picks the price on swaps. Typhoon refuses a swap
                that gives back less than 95% of what it puts in, so if it were
                hacked, it could lose at most 5% of each swap, within the limits
                you set.
              </AlertDescription>
            </Alert>
          )}
          {missing.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              {missing.map((k) => (
                <Button
                  key={k.symbol}
                  variant="outline"
                  size="sm"
                  disabled={full}
                  onClick={() => addToken(k.address, k.symbol)}
                >
                  <PlusIcon data-icon="inline-start" />
                  Add {k.symbol}
                </Button>
              ))}
              <span className="text-xs text-muted-foreground">
                These apps use {missing.map((k) => k.symbol).join(" and ")}: add
                a spending amount for {missing.length === 1 ? "it" : "them"} so{" "}
                {t.vaultLabel} can use {missing.length === 1 ? "it" : "them"}.
              </span>
            </div>
          )}
          {on("endur") && !listsXstrk && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                disabled={full}
                onClick={() => addToken(MAINNET.XSTRK, "xSTRK")}
              >
                <PlusIcon data-icon="inline-start" />
                Add xSTRK
              </Button>
              <span className="text-xs text-muted-foreground">
                Staking gives {t.vaultLabel} xSTRK: add a spending amount for
                it, or {t.vaultLabel} can’t move it.
              </span>
            </div>
          )}
          {vesuToAdd.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              {vesuToAdd.map((m) => (
                <Button
                  key={m.symbol}
                  variant="outline"
                  size="sm"
                  disabled={full}
                  onClick={() => addToken(m.vToken, m.symbol)}
                >
                  <PlusIcon data-icon="inline-start" />
                  Add {m.symbol}
                </Button>
              ))}
              <span className="text-xs text-muted-foreground">
                Lending gives {t.vaultLabel} a receipt token: add a spending
                amount for it, or {t.vaultLabel} can’t take the loan back.
              </span>
            </div>
          )}
          {added.length > 0 && (
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm text-muted-foreground">
                {added
                  .join(added.length === 2 ? " and " : ", ")
                  .replace(/, ([^,]*)$/, " and $1")}{" "}
                added with a limit of 0. Set an amount for{" "}
                {added.length === 1 ? "it" : "them"} so {t.vaultLabel} can use{" "}
                {added.length === 1 ? "it" : "them"}.
              </span>
              <Button variant="outline" size="sm" onClick={onOpenLimits}>
                Set how much {t.vaultLabel} can spend
              </Button>
            </div>
          )}
          {on("shadow") && (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                Money {t.vaultLabel} moves there counts toward how much it can
                spend. Once there, {t.vaultLabel} decides what to do with it:
                Typhoon doesn’t check those trades, so a bad trade or a mistake
                can lose it. Keep the spending limits at what you’re willing to
                risk there.
              </AlertDescription>
            </Alert>
          )}
          {bridgeOutBlocked && (
            <Alert variant="warning">
              <TriangleAlertIcon />
              <AlertDescription>
                To let {t.vaultLabel} send USDC to another chain, also let it
                make withdrawals, add how much USDC it can spend, and
                add the receiving address to the wallets {t.vaultLabel} can pay
                (if you use a list).
              </AlertDescription>
            </Alert>
          )}
        </FieldGroup>
      )}
    </Section>
  )
}

const MODES: { value: ServiceMode; label: string; help: string }[] = [
  { value: "ask", label: "Ask me every time", help: "It sends you a link for each purchase and buys only after you approve it." },
  { value: "auto-up-to", label: "On its own up to…", help: "It buys on its own up to the amount you set, and asks you above it." },
  { value: "auto", label: "On its own", help: "It buys anything within the max per purchase without asking you." },
]

const dollarText = (x: string) => x.trim().replace(/^\$/, "")
const isDollars = (x: string) => /^\d*\.?\d{0,6}$/.test(dollarText(x)) && Number(dollarText(x)) > 0

/** One service, turned on: its max per purchase, how it buys, and its wallet. */
function ServiceSettings({ kind }: { kind: number }) {
  const t = useTyphoon()
  const d = t.session.draft
  const sv = serviceDraft(d, kind)
  const info = serviceByKind(kind)
  if (!sv || !info) return null
  const who = t.vaultLabel
  const set = (patch: Partial<ServiceDraft>) =>
    t.updateDraft((x) => {
      const target = serviceDraft(x, kind)
      if (target) Object.assign(target, patch)
    })
  const maxError = !dollarText(sv.maxPerPurchase)
    ? "Enter the most one purchase can cost."
    : !isDollars(sv.maxPerPurchase)
      ? "Enter a dollar amount above $0, like 50."
      : undefined
  const max = Number(dollarText(sv.maxPerPurchase) || "0")
  const belowLaso = !maxError && max < info.minUsd
  const upError =
    sv.mode !== "auto-up-to"
      ? undefined
      : !dollarText(sv.autoUpTo)
        ? "Enter the most it can spend without asking you."
        : !isDollars(sv.autoUpTo)
          ? "Enter a dollar amount above $0, like 20."
          : Number(dollarText(sv.autoUpTo)) > max
            ? "It can’t be more than the max per purchase."
            : undefined
  const missing = sv.mode === "ask" ? [] : autoModeMissing(d, kind)
  const wallet = t.serviceWallet(kind)
  return (
    <div className="ml-0 flex flex-col gap-4 rounded-lg border bg-muted/30 p-4 sm:ml-1">
      {info.needsIdCheck && (
        <IdCheckCallout kind={kind} agentName={who} vaultAddress={t.session.vault} serviceWalletAddress={wallet} />
      )}
      <HumanStepNote kind={kind} />
      <Field data-invalid={maxError ? true : undefined}>
        <FieldLabel htmlFor={`service-${kind}-max`}>Max per purchase</FieldLabel>
        <InputGroup className="sm:w-56">
          <InputGroupAddon>
            <InputGroupText>$</InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id={`service-${kind}-max`}
            name={`service-${kind}-max`}
            value={sv.maxPerPurchase}
            inputMode="decimal"
            autoComplete="off"
            aria-invalid={maxError ? true : undefined}
            onChange={(e) => set({ maxPerPurchase: e.target.value })}
          />
        </InputGroup>
        <FieldDescription>
          {maxError ??
            (belowLaso
              ? `Laso’s smallest ${info.name.toLowerCase()} is $${info.minUsd}, so ${who} can’t buy one under this max.`
              : `Fees included. Laso sells from $${info.minUsd} to $${info.maxUsd.toLocaleString("en-US")}${info.feeBps ? `, plus a ${info.feeBps / 100}% fee` : ""}.`)}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel id={`service-${kind}-mode-label`}>How {who} buys</FieldLabel>
        <ToggleGroup
          type="single"
          variant="outline"
          value={sv.mode}
          aria-labelledby={`service-${kind}-mode-label`}
          onValueChange={(v) => v && set({ mode: v as ServiceMode })}
          className="flex flex-wrap justify-start"
        >
          {MODES.map((m) => (
            <ToggleGroupItem key={m.value} value={m.value} className="px-3 text-[0.8125rem]">
              {m.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <FieldDescription>{MODES.find((m) => m.value === sv.mode)!.help}</FieldDescription>
      </Field>
      {sv.mode === "auto-up-to" && (
        <Field data-invalid={upError ? true : undefined}>
          <FieldLabel htmlFor={`service-${kind}-auto`}>Without asking, up to</FieldLabel>
          <InputGroup className="sm:w-56">
            <InputGroupAddon>
              <InputGroupText>$</InputGroupText>
            </InputGroupAddon>
            <InputGroupInput
              id={`service-${kind}-auto`}
              name={`service-${kind}-auto`}
              value={sv.autoUpTo}
              placeholder="20"
              inputMode="decimal"
              autoComplete="off"
              aria-invalid={upError ? true : undefined}
              onChange={(e) => set({ autoUpTo: e.target.value })}
            />
          </InputGroup>
          <FieldDescription>{upError ?? "Above this, it asks you first."}</FieldDescription>
        </Field>
      )}
      {missing.length > 0 && (
        <p className="rounded-md bg-warning/10 px-3 py-2 text-[0.8125rem] leading-relaxed text-warning">
          To let {who} buy without asking you, add {missing.join(" and ")} below.
        </p>
      )}
      {wallet && (
        <p className="text-xs text-muted-foreground">
          Pays from its own wallet for this service:{" "}
          <span className="font-mono text-foreground" translate="no" title={wallet}>
            {`${wallet.slice(0, 8)}…${wallet.slice(-6)}`}
          </span>{" "}
          on Base.
        </p>
      )}
    </div>
  )
}

/**
 * The Real-world tab: which Laso services the agent may pay for, saved in its guardrails like the
 * apps. Each has its own wallet on Base, so the proof knows which service a payment is for, and
 * checks its max and, unless the owner lets it buy on its own, the owner's approval.
 */
function RealWorld({ onOpenLimits }: { onOpenLimits: () => void }) {
  const t = useTyphoon()
  const d = t.session.draft
  const [usdcAdded, setUsdcAdded] = useState(false)
  const who = t.vaultLabel
  const mainnet = t.settings.chainId === "SN_MAIN"
  const bridgeOut = bridgeOutAdapter(t.settings.chainId)
  const services = d.services ?? []
  const per = perPeriod(d.window)
  const usdcAt = mainnet ? usdcRule(d, MAINNET.USDC) : -1
  const usdc = usdcAt >= 0 ? d.rules[usdcAt] : undefined
  const largest = services.reduce((m, sv) => Math.max(m, Number(dollarText(sv.maxPerPurchase) || "0")), 0)
  const usdcBelow = usdc && largest > 0 && Number(usdc.perTx || "0") < largest
  const toggle = (kind: number, on: boolean) => {
    if (on) {
      let added = false
      t.updateDraft((x) => {
        added = turnOnService(x, kind, { bridgeOut, usdc: mainnet ? MAINNET.USDC : undefined }).usdcAdded
      })
      if (added) setUsdcAdded(true)
    } else {
      t.updateDraft((x) => turnOffService(x, kind, { bridgeOut }))
    }
  }
  return (
    <>
      <Section
        id="real-world"
        title="What it can buy"
        description={`Choose what ${who} can pay for in the real world, with your USDC, through Laso. Your choices are saved in its guardrails: it can’t use anything you leave off.`}
      >
        <FieldGroup>
          {!mainnet && (
            <Alert>
              <CreditCardIcon />
              <AlertDescription>
                On the test network your choices and approvals are saved like on Mainnet, but {who} can’t
                buy anything: Laso works only on Mainnet.
              </AlertDescription>
            </Alert>
          )}
          <Alert>
            <ArrowLeftRightIcon />
            <AlertDescription>{BRIDGE_STEP_NOTE}</AlertDescription>
          </Alert>
          <Alert>
            <ShieldCheckIcon />
            <AlertDescription>{ID_CHECK_NOTE}</AlertDescription>
          </Alert>
          {REAL_WORLD_SERVICES.map((info) => {
            const on = services.some((sv) => sv.kind === info.kind)
            return (
              <div key={info.kind} className="flex flex-col gap-3">
                <Field orientation="horizontal">
                  <FieldContent>
                    <FieldLabel htmlFor={`service-${info.kind}`} className="flex flex-wrap items-center gap-2">
                      {info.name}
                      {info.needsIdCheck && (
                        <IdCheckBadge kind={info.kind} vaultAddress={t.session.vault} serviceWalletAddress={t.serviceWallet(info.kind)} />
                      )}
                    </FieldLabel>
                    <FieldDescription>{info.description}</FieldDescription>
                    <p className="flex items-start gap-1.5 text-[0.8125rem] text-muted-foreground">
                      <ClockIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span>
                        <span className="font-medium text-foreground">Delivery:</span> {info.deliveryTime}
                      </span>
                    </p>
                  </FieldContent>
                  <Switch
                    id={`service-${info.kind}`}
                    checked={on}
                    onCheckedChange={(v) => toggle(info.kind, v)}
                  />
                </Field>
                {on && <ServiceSettings kind={info.kind} />}
              </div>
            )
          })}
          {services.length > 0 && t.serviceWallet(services[0].kind) === undefined && (
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="outline" size="sm" onClick={() => void t.openServiceWallets()} disabled={t.busy.guardrails}>
                {t.busy.guardrails ? <Spinner data-icon="inline-start" /> : <CreditCardIcon data-icon="inline-start" />}
                {t.busy.guardrails ? "Waiting for your wallet…" : "Show its wallets"}
              </Button>
              <span className="text-xs text-muted-foreground">
                One signature with your wallet. It’s free and sends nothing. Saving asks for it too.
              </span>
            </div>
          )}
          {services.length > 0 && mainnet && !usdc && (
            <p className="text-[0.8125rem] text-muted-foreground">
              Purchases count toward your dollar limits:{" "}
              {d.usdcPerWindow?.trim() ? `$${dollarText(d.usdcPerWindow)} ${per}` : "set them"} under{" "}
              <button
                type="button"
                onClick={onOpenLimits}
                className="rounded-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                Spending &amp; wallets
              </button>
              .
            </p>
          )}
          {services.length > 0 && usdc && (
            <Field>
              <FieldLabel htmlFor="real-world-period">{maxPerPeriod(d.window, "USDC")}</FieldLabel>
              <InputGroup className="sm:w-56">
                <InputGroupAddon>
                  <InputGroupText>$</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="real-world-period"
                  name="real-world-period"
                  value={usdc.perWindow}
                  inputMode="decimal"
                  autoComplete="off"
                  onChange={(e) =>
                    t.updateDraft((x) => {
                      const i = usdcRule(x, MAINNET.USDC)
                      if (i >= 0) x.rules[i].perWindow = e.target.value
                    })
                  }
                />
              </InputGroup>
              <FieldDescription>
                All of {who}’s USDC spending {per}, every purchase included.
                {usdcAdded ? " Added for you: change it here or under Spending & wallets." : ""}
              </FieldDescription>
            </Field>
          )}
          {usdcBelow && (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  t.updateDraft((x) => {
                    const i = usdcRule(x, MAINNET.USDC)
                    if (i >= 0) x.rules[i].perTx = String(largest)
                  })
                }
              >
                Raise it to ${largest}
              </Button>
              <span className="text-xs text-muted-foreground">
                {who} can spend at most ${usdc!.perTx || "0"} of USDC per payment, so purchases above that are refused.
              </span>
            </div>
          )}
        </FieldGroup>
      </Section>
      {services.length > 0 && (
        <Section
          id="real-world-profile"
          title="Delivery and receipts"
          description={`${who} uses these when it checks out, and can’t change them. Needed before it can buy on its own.`}
        >
          <FieldGroup>
            <DeliveryAddressFields />
            <Field>
              <FieldLabel htmlFor="receipt-email">Email for receipts</FieldLabel>
              <Input
                id="receipt-email"
                name="receipt-email"
                type="email"
                className="sm:w-80"
                value={d.receiptEmail ?? ""}
                placeholder="you@example.com"
                autoComplete="email"
                spellCheck={false}
                onChange={(e) => t.updateDraft((x) => void (x.receiptEmail = e.target.value))}
              />
              <FieldDescription>Shops send every receipt here, so you see each purchase.</FieldDescription>
            </Field>
          </FieldGroup>
        </Section>
      )}
      {services.length > 0 && (
        <Section
          id="real-world-approvals"
          title="Approving a purchase"
          description={`When a purchase needs your OK, ${who} sends you a link. Open it, check what it buys and tap Approve: no wallet popup. An approval works once, for one hour, up to the amount shown.`}
        >
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>
              Typhoon checks which service each payment is for, its amount and your approval. It can’t
              see the item a shop sells: keep each max per purchase at what you’re willing to spend at
              once, and choose “Ask me every time” where you want to see each purchase first.
            </AlertDescription>
          </Alert>
        </Section>
      )}
    </>
  )
}

function Ciphertext() {
  const t = useTyphoon()
  const e = t.session.encrypted
  if (!e || !e.ciphertext.length) return null
  const rows: [string, string][] = [
    ...(isBnb(t.settings.chainId)
      ? ([["iv", hex(e.ephemeralPubkey)]] as [string, string][])
      : ([["R.x", hex(e.ephemeralPubkey)], ["salt", hex(e.salt)]] as [string, string][])),
    ["commitment", hex(e.commitment)],
    ...e.ciphertext
      .slice(0, 6)
      .map((c, i): [string, string] => [`c[${i}]`, hex(c)]),
  ]
  return (
    <Section
      id="ciphertext"
      title="What others see"
      description={`To everyone except you and ${t.vaultLabel}, saved rules are scrambled data like this. Nobody can read them from it.`}
    >
      <Collapsible className="flex flex-col gap-3">
        <div className="relative">
          <CipherTexture rows={4} seed={e.ciphertext.length} />
        </div>
        <CollapsibleTrigger asChild>
          <Button variant="outline" size="sm" className="self-start">
            <LockKeyholeIcon data-icon="inline-start" />
            Show technical details
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="rounded-md bg-terminal p-4 text-terminal-foreground">
            <Ledger
              className="[&_dd]:text-terminal-foreground [&_div]:border-white/10 [&_dt]:font-mono [&_dt]:text-xs [&_dt]:text-terminal-foreground/50"
              rows={[
                ...rows.map(([k, v]): [ReactNode, ReactNode] => [
                  k,
                  <code className="font-mono text-xs break-all">{v}</code>,
                ]),
                [
                  "…",
                  <span className="text-xs text-terminal-foreground/50">
                    {e.ciphertext.length} words
                  </span>,
                ],
              ]}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Section>
  )
}

interface SummaryRow {
  label: string
  value: string
  sub?: string
  warn?: boolean
}

const cap = (x: string) => x[0].toUpperCase() + x.slice(1)

/**
 * The draft as short label/value rows for the rail: same meaning as describeDraft (which still
 * drives the warnings count), in the fewest words. Display only.
 */
function summaryRows(
  d: Draft,
  tokenName: (token: string) => string | undefined,
  bridgeOut?: bigint
): SummaryRow[] {
  const per = perPeriod(d.window)
  const rows: SummaryRow[] = []
  const dollars = (v?: string) => {
    const x = (v ?? "").trim().replace(/^\$/, "")
    return x ? `$${x}` : "No limit"
  }
  if (hasUsdcDraft(d)) {
    rows.push({ label: "Per payment", value: dollars(d.usdcPerTx), sub: "All tokens, in dollars" })
    rows.push({ label: cap(per), value: dollars(d.usdcPerWindow), sub: "All tokens, in dollars" })
  } else if (!d.rules.length) {
    rows.push({ label: "Spending", value: "Nothing allowed", sub: "Add a dollar limit or a token", warn: true })
  }
  for (const r of d.rules) {
    const name = (r.token.trim() && tokenName(r.token)) || (r.token.trim() ? "Another token" : "Token not picked")
    rows.push({
      label: name,
      value: `${r.perTx || "?"} per payment`,
      sub: `${r.perWindow || "?"} ${per}`,
      warn: !r.token.trim() || !r.perTx || !r.perWindow,
    })
  }
  const max = Number(d.maxTxs || "0")
  rows.push({ label: "Payments", value: max > 0 ? `${max} ${per}` : "No limit" })
  const filled = d.recipients.filter((x) => x.trim()).length
  const capped = d.recipients.filter((x, i) => x.trim() && (d.recipientLimits?.[i] ?? "").trim()).length
  rows.push(
    d.enforceAllowlist
      ? filled
        ? {
            label: "Can pay",
            value: `${filled} ${filled === 1 ? "wallet" : "wallets"} on your list`,
            ...(capped ? { sub: `${capped} with a limit of ${capped === 1 ? "its" : "their"} own` } : {}),
          }
        : { label: "Can pay", value: "Nobody yet", sub: "Your list is empty", warn: true }
      : { label: "Can pay", value: "Any wallet", sub: "No list of wallets", warn: true }
  )
  rows.push({ label: "Withdrawals", value: d.allowWithdraw ? "Allowed" : "Not allowed" })
  // The bridge real-world purchases use is shown as its own row, not as an app.
  const services = d.services ?? []
  const apps = d.protocols.flatMap((p) => {
    try {
      if (services.length && bridgeOut !== undefined && BigInt(p) === bridgeOut) return []
      return [protocolName(BigInt(p)) ?? "Another app"]
    } catch {
      return ["Another app"]
    }
  })
  rows.push(
    apps.length
      ? apps.length > 2
        ? { label: "Apps", value: `${apps.length} apps`, sub: "It picks the price on each", warn: true }
        : { label: "Apps", value: apps.join(", "), sub: "It picks the price", warn: true }
      : { label: "Apps", value: "None" }
  )
  if (services.length) {
    const alone = services.filter((sv) => sv.mode !== "ask").length
    rows.push({
      label: "Real world",
      value:
        services.length === 1
          ? (serviceByKind(services[0].kind)?.name ?? "1 service")
          : `${services.length} services`,
      sub: alone === 0 ? "Asks you every time" : alone === services.length ? "Buys on its own" : `${alone} on its own`,
      warn: services.some((sv) => !sv.maxPerPurchase.trim()),
    })
  } else {
    rows.push({ label: "Real world", value: "Nothing" })
  }
  const tr = d.trading
  if (tr) {
    const tokens = tr.tokens.filter((x) => x.trim()).length
    rows.push({
      label: "Trading",
      value: tr.mode === "ask" ? "Asks you for every buy" : `On its own up to $${(tr.autoUpTo || "?").replace(/^\$/, "")}`,
      sub:
        (tr.list === "allow"
          ? `${tokens} ${tokens === 1 ? "token" : "tokens"}`
          : tokens
            ? `Any token but ${tokens}`
            : "Any token") + (tr.onlyTrade ? ", trading only" : ""),
      warn: tr.list === "allow" && !tokens,
    })
  } else {
    rows.push({ label: "Trading", value: "Off" })
  }
  rows.push({
    label: "Ends",
    value: d.expiry === "never" ? "No end date" : `After ${d.expiryDays || "?"}\u00a0days`,
  })
  return rows
}

function PolicyRail() {
  const t = useTyphoon()
  const s = t.session
  const rows = summaryRows(s.draft, (token) => t.tokenName(token), bridgeOutAdapter(t.settings.chainId))
  const state = s.draftDirty
    ? { variant: "warning" as const, word: "Unsaved changes" }
    : s.draftSaved
      ? { variant: "success" as const, word: "Saved" }
      : s.version
        ? { variant: "neutral" as const, word: "New draft" }
        : { variant: "warning" as const, word: "Not saved yet" }
  return (
    <Panel className="flex flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="heading text-base leading-6">Summary</h2>
          <p className="text-xs text-muted-foreground">What {t.vaultLabel} will be allowed to do</p>
        </div>
        <Badge variant={state.variant}>{state.word}</Badge>
      </div>
      {!s.draftDirty && !s.draftSaved && s.version ? (
        <p className="mx-5 mb-2 rounded-md bg-muted/60 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          The saved rules stay hidden until you sign with your wallet. Saving this draft replaces them.{" "}
          <button
            type="button"
            onClick={() => void t.loadAgent()}
            disabled={t.busy.details}
            className="rounded-sm font-medium text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-50"
          >
            {t.busy.details ? "Waiting for your wallet…" : "Show saved rules"}
          </button>
        </p>
      ) : null}
      <dl className="flex flex-col px-5 pb-2">
        {rows.map((r, i) => (
          <div key={i} className="flex items-start justify-between gap-4 border-b py-2.5 last:border-b-0">
            <dt className="min-w-0 pt-px text-[0.8125rem] wrap-anywhere text-muted-foreground">{r.label}</dt>
            <dd className={cn("flex min-w-0 flex-col items-end text-right text-sm font-medium wrap-anywhere", r.warn && "text-warning")}>
              <span className="flex items-center gap-1.5">
                {r.warn && <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />}
                {r.value}
              </span>
              {r.sub && <span className="text-xs font-normal text-muted-foreground">{r.sub}</span>}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-3 border-t bg-muted/35 px-5 py-4">
        <p className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
          <EyeOffIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          Encrypted so only you and {t.vaultLabel} can read these rules.
        </p>
        <StatusAlert status={t.status.guardrails} />
        <Button size="lg" className="w-full" onClick={() => void t.saveGuardrails()} disabled={t.busy.guardrails}>
          {t.busy.guardrails ? <Spinner data-icon="inline-start" /> : <ShieldCheckIcon data-icon="inline-start" />}
          {t.busy.guardrails ? "Saving…" : "Save guardrails"}
        </Button>
      </div>
    </Panel>
  )
}

/** Below xl the rail sits after the form; keep the save action reachable while editing. */
function MobileSaveBar() {
  const t = useTyphoon()
  const warn = describeDraft(t.session.draft, t.tokenName, t.vaultLabel).filter(
    (l) => l.tone === "warn"
  ).length
  return (
    <div className="mobile-save sticky bottom-0 z-10 -mx-4 flex items-center justify-between gap-3 border-t bg-background/90 px-4 py-3 backdrop-blur-md sm:-mx-6 sm:px-6 @4xl/main:hidden">
      <button type="button" className="min-h-10 text-left text-xs font-medium text-muted-foreground underline underline-offset-4"
        onClick={() => {
          const summary = document.getElementById("policy-summary")
          summary?.focus({ preventScroll: true })
          summary?.scrollIntoView({ block: "start" })
        }}>
        {warn ? (
          <span className="text-warning">
            {warn} item{warn === 1 ? "" : "s"} to review
          </span>
        ) : (
          "Review summary"
        )}
      </button>
      <Button
        size="sm"
        className="min-h-10"
        onClick={() => void t.saveGuardrails()}
        disabled={t.busy.guardrails}
      >
        {t.busy.guardrails ? (
          <Spinner data-icon="inline-start" />
        ) : (
          <ShieldCheckIcon data-icon="inline-start" />
        )}
        {t.busy.guardrails ? "Saving…" : "Save guardrails"}
      </Button>
    </div>
  )
}

function useGuardrailsTab(): [GuardrailsTab, (tab: GuardrailsTab) => void] {
  const [tab, setTab] = useState<GuardrailsTab>(() =>
    parseGuardrailsTab(location.hash)
  )
  useEffect(() => {
    const on = () => setTab(parseGuardrailsTab(location.hash))
    window.addEventListener("hashchange", on)
    window.addEventListener("popstate", on)
    return () => {
      window.removeEventListener("hashchange", on)
      window.removeEventListener("popstate", on)
    }
  }, [])
  const set = (next: GuardrailsTab) => {
    setTab(next)
    const hash = guardrailsHash(next)
    if (location.hash !== hash) history.replaceState(null, "", hash)
  }
  return [tab, set]
}

function Editor() {
  const [chosen, setTab] = useGuardrailsTab()
  const bnb = useBnb()
  const tab = bnb ? "general" : chosen
  const pendingScroll = useRef<string | null>(null)
  useEffect(() => {
    const id = pendingScroll.current
    if (tab !== "general" || !id) return
    pendingScroll.current = null
    const frame = requestAnimationFrame(() =>
      document
        .getElementById(id)
        ?.scrollIntoView({ behavior: "smooth", block: "start" })
    )
    return () => cancelAnimationFrame(frame)
  }, [tab])
  const openLimits = () => {
    pendingScroll.current = "limits"
    setTab("general")
  }
  return (
    <Tabs
      value={tab}
      onValueChange={(v) => setTab(v as GuardrailsTab)}
      className="gap-0"
    >
      <TabsList
        aria-label="Guardrails sections"
        className="guardrail-tabs mb-5 border"
      >
        <TabsTrigger value="general">
          <CircleDollarSignIcon />
          Spending &amp; wallets
        </TabsTrigger>
        <TabsTrigger value="defi" disabled={bnb} title={bnb ? "Coming soon on BNB Chain" : undefined}>
          <BlocksIcon />
          Apps
        </TabsTrigger>
        <TabsTrigger value="real-world" disabled={bnb} title={bnb ? "Coming soon on BNB Chain" : undefined}>
          <ShoppingBagIcon />
          Real-world
        </TabsTrigger>
        <TabsTrigger value="trading" disabled={bnb} title={bnb ? "Coming soon on BNB Chain" : undefined}>
          <CandlestickChartIcon />
          Trading
        </TabsTrigger>
      </TabsList>
      <div className="grid gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col">
          <TabsContent
            value="general"
            className="flex min-w-0 flex-col gap-5 rounded-xl text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <AllTokenLimits />
            <TokenRules />
            <WindowAndRate />
            <Recipients />
            <Ciphertext />
          </TabsContent>
          <TabsContent
            value="defi"
            className="flex min-w-0 flex-col gap-5 rounded-xl text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <Protocols onOpenLimits={openLimits} />
          </TabsContent>
          <TabsContent
            value="real-world"
            className="flex min-w-0 flex-col gap-5 rounded-xl text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <RealWorld onOpenLimits={openLimits} />
          </TabsContent>
          <TabsContent
            value="trading"
            className="flex min-w-0 flex-col gap-5 rounded-xl text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4 focus-visible:ring-offset-background"
          >
            <TradingRulesTab />
          </TabsContent>
        </div>
        <div id="policy-summary" tabIndex={-1} className="scroll-mt-4 rounded-xl focus-visible:ring-2 focus-visible:ring-ring @4xl/main:sticky @4xl/main:top-20 @4xl/main:self-start">
          <PolicyRail />
        </div>
        <MobileSaveBar />
      </div>
    </Tabs>
  )
}

export function GuardrailsPage() {
  const t = useTyphoon()
  const v = t.session.version
  const ready = t.connected && t.session.vault !== undefined
  return (
    <div className="flex flex-col">
      <PageHeader
        title="Guardrails"
        description={
          isBnb(t.settings.chainId)
            ? `Set spending limits and trusted wallets for ${ready ? t.vaultLabel : "your agent"}. Apps, purchases and trading are coming soon on BNB Chain.`
            : `Set spending limits, trusted wallets, app permissions, purchase approvals and trading rules for ${ready ? t.vaultLabel : "your agent"}.`
        }
        actions={
          ready &&
          (v ? (
            <Badge variant="success">Guardrails active</Badge>
          ) : (
            <Badge variant="warning">Not set: can’t pay yet</Badge>
          ))
        }
      />
      <RequireVault>
        {t.session.viewingKeyError ? <p role="status">{t.session.viewingKeyError}</p> : <Editor />}
      </RequireVault>
    </div>
  )
}
