// Plain-language summary of the guardrails draft, for the editor's summary panel. Display only:
// it never throws and never feeds the on-chain encoding (that stays in draftToGuardrails).

import { protocolName, tokenSymbol } from "./networks.ts"
import { hasUsdcDraft, perPeriod, type Draft } from "./guardrails.ts"

const shortAddr = (s: string) => {
  const t = s.trim()
  const known = tokenSymbol(t)
  if (known) return known
  return t ? "another token" : "a token you haven’t picked"
}

export interface PolicyLine {
  label: string
  text: string
  tone?: "warn"
}

export function describeDraft(
  d: Draft,
  tokenName?: (token: string) => string | undefined,
  agent = "The agent"
): PolicyLine[] {
  const per = perPeriod(d.window)
  const who = agent
  const lines: PolicyLine[] = []
  const general = hasUsdcDraft(d)
  if (general) {
    const dollars = (v: string | undefined) => {
      const t = (v ?? "").trim().replace(/^\$/, "")
      return t ? `$${t}` : "$?"
    }
    lines.push({
      label: "All tokens",
      text: `Max ${dollars(d.usdcPerTx)} per payment, and max ${dollars(d.usdcPerWindow)} ${per}, counted across every token without its own limit, at its price when ${who} pays. A token Typhoon can’t price can’t be spent unless you give it its own limit.`,
    })
  } else if (!d.rules.length) {
    lines.push({
      label: "Tokens",
      text: `${who} can’t spend any token. Set limits for all tokens, or add a token.`,
      tone: "warn",
    })
  }
  d.rules.forEach((r) => {
    const name = tokenName?.(r.token) ?? shortAddr(r.token)
    lines.push({
      label: name,
      text: `Max ${r.perTx || "?"} ${name} per payment, and max ${r.perWindow || "?"} ${name} ${per}.${general ? ` This replaces the limits for all tokens for ${name}.` : ""}`,
    })
  })
  const max = Number(d.maxTxs || "0")
  lines.push({
    label: "Payments",
    text:
      max > 0
        ? `Max ${max} ${max === 1 ? "payment" : "payments"} ${who} can make ${per}.`
        : `${who} may make as many payments as it needs ${per}.`,
  })
  const filled = d.recipients.filter((r) => r.trim()).length
  const capped = d.recipients.filter((r, i) => r.trim() && (d.recipientLimits?.[i] ?? "").trim()).length
  const cappedText = capped
    ? ` ${capped === 1 ? "One of them has" : `${capped} of them have`} a limit of ${capped === 1 ? "its" : "their"} own per payment.`
    : ""
  lines.push(
    d.enforceAllowlist
      ? {
          label: "Wallets",
          text: filled
            ? `${who} can only pay the ${filled === 1 ? "wallet" : `${filled} wallets`} you listed.${cappedText}`
            : `Your list is empty, so ${who} can’t pay anyone.`,
          tone: filled ? undefined : "warn",
        }
      : {
          label: "Wallets",
          text: `${who} can pay any wallet that can receive private payments.`,
          tone: "warn",
        }
  )
  lines.push({
    label: "Withdrawals",
    text: d.allowWithdraw
      ? `${who} can make withdrawals to public addresses.`
      : `${who} can’t make withdrawals.`,
  })
  lines.push(describeProtocols(d.protocols, who))
  const tr = d.trading
  if (tr) {
    const tokens = tr.tokens.filter((x) => x.trim()).map((x) => tokenName?.(x) ?? shortAddr(x))
    const what =
      tr.list === "allow"
        ? tokens.length
          ? `only ${tokens.join(", ")}`
          : "nothing yet (add tokens)"
        : tokens.length
          ? `any token except ${tokens.join(", ")}`
          : "any token Typhoon can price"
    const ok =
      tr.mode === "ask"
        ? "It asks you before every buy."
        : `It buys on its own up to $${(tr.autoUpTo || "?").replace(/^\$/, "")} and asks you above.`
    lines.push({
      label: "Trading",
      text: `${who} may buy ${what} with USDC, from $${(tr.bank || "?").replace(/^\$/, "")} of trading money, and sell back to USDC. ${ok}${tr.onlyTrade ? ` It can’t pay or withdraw anything.` : ""} Stops and loss limits are checked in every trade.`,
      tone: tr.list === "allow" && !tokens.length ? "warn" : undefined,
    })
  }
  lines.push({
    label: "Until",
    text:
      d.expiry === "never"
        ? `${who} can keep paying with no end date.`
        : `${who} stops paying after ${d.expiryDays || "?"} days.`,
  })
  return lines
}

/** The protocols the agent may use (swap, stake, lend, other apps), by name. */
export function describeProtocols(
  protocols: string[],
  agent = "The agent"
): PolicyLine {
  if (!protocols.length)
    return { label: "Apps", text: `${agent} isn’t allowed to use any apps.` }
  const names = protocols.map((p) => {
    try {
      return protocolName(BigInt(p)) ?? "another app"
    } catch {
      return "another app"
    }
  })
  return {
    label: "Apps",
    text: `${agent} may use ${names.join(", ")}. ${agent} picks the price, within the amounts you set.`,
    tone: "warn",
  }
}
