// The real-world services (Laso products) an owner can let the agent pay for, and what each one
// may do at Laso. The guardrails store each allowed service as (kind, wallet, max per purchase,
// max without approval) (`RealWorldService`); every service has its own wallet on Base, so the
// destination of a bridge out tells the derive which service it pays for.
//
// The same list is in the skill (skill/typhoon-agentic-wallet/scripts/services.js): the kinds,
// and the Laso routes a service's wallet may use. Laso's prices: https://laso.finance/get-pricing.

/** A service's number in the guardrails (`RealWorldService.kind`). Never reuse one. */
export const SERVICE_KIND = {
  USA_CARD: 1,
  INTL_CARD: 2,
  GIFT_CARDS: 3,
  SUBSCRIPTIONS: 4,
  VENMO_PAYPAL: 5,
  BANK: 6,
  DEBIT_PAYOUTS: 7,
} as const;

export type ServiceKind = (typeof SERVICE_KIND)[keyof typeof SERVICE_KIND];

export interface ServiceInfo {
  kind: ServiceKind;
  /** The skill's name for it (`typhoon-agent services`). */
  id: string;
  /** What the owner reads. */
  name: string;
  description: string;
  /** Laso's paid routes this service's wallet may pay (x402). */
  paidRoutes: readonly string[];
  /** Laso's smallest and largest amount for one purchase, in dollars. */
  minUsd: number;
  maxUsd: number;
  /** Laso's fee on top of the amount, in basis points, and its least fee in dollars. */
  feeBps: number;
  minFeeUsd: number;
  /** Laso checks the account holder's identity first (once per service wallet). */
  needsIdCheck: boolean;
  /** A suggested max per purchase, in dollars. */
  suggestedMaxUsd: number;
  /** How long Laso takes to deliver or credit it, as the owner reads it. */
  deliveryTime: string;
  /** Short phrase after "Paid to Laso ·" for a payment sent to Laso. */
  fulfillmentLabel: string;
}

/** The first step of every real-world purchase: USDC moves from Starknet to the service's wallet on Base. */
export const BRIDGE_STEP_NOTE =
  "Before each purchase, the USDC first moves from Starknet to that service’s wallet on Base through Circle’s CCTP bridge. This usually takes a few minutes; Real-world spending shows it as “Bridging to Base” until it arrives.";

export const SERVICES: readonly ServiceInfo[] = [
  {
    kind: SERVICE_KIND.USA_CARD,
    id: "usa-card",
    name: "US prepaid card",
    description: "A one-time Visa card for an online purchase at a US shop. Not for subscriptions.",
    paidRoutes: ["/get-card"],
    minUsd: 5,
    maxUsd: 1000,
    feeBps: 0,
    minFeeUsd: 0,
    needsIdCheck: false,
    suggestedMaxUsd: 50,
    deliveryTime: "~7-10 seconds",
    fulfillmentLabel: "Typically ready in ~7-10 seconds",
  },
  {
    kind: SERVICE_KIND.INTL_CARD,
    id: "intl-card",
    name: "International card",
    description: "A one-time card for shops outside the US, from $100. Laso’s team issues it within a day.",
    paidRoutes: ["/order-intl-card"],
    minUsd: 100,
    maxUsd: 1000,
    feeBps: 380,
    minFeeUsd: 0,
    needsIdCheck: false,
    suggestedMaxUsd: 150,
    deliveryTime: "Up to 24 hours (manual fulfillment by Laso; can take longer on weekends)",
    fulfillmentLabel: "Typically fulfilled within 24h",
  },
  {
    kind: SERVICE_KIND.GIFT_CARDS,
    id: "gift-cards",
    name: "Gift cards",
    description: "Gift cards for brands like Amazon, Uber, Steam or Netflix, in many countries.",
    paidRoutes: ["/order-gift-card"],
    minUsd: 5,
    maxUsd: 9000,
    feeBps: 480,
    minFeeUsd: 0,
    needsIdCheck: false,
    suggestedMaxUsd: 50,
    deliveryTime: "Instant",
    fulfillmentLabel: "Delivered instantly",
  },
  {
    kind: SERVICE_KIND.SUBSCRIPTIONS,
    id: "subscriptions",
    name: "Subscriptions",
    description: "A reloadable card for monthly bills: ads, AI tools, software. It keeps a balance and is charged again each month.",
    paidRoutes: ["/fund-card-balance"],
    minUsd: 5,
    maxUsd: 10000,
    feeBps: 0,
    minFeeUsd: 0,
    needsIdCheck: true,
    suggestedMaxUsd: 100,
    deliveryTime: "Immediate top-up on Base (after one-time ID check)",
    fulfillmentLabel: "Card balance topped up right away on Base",
  },
  {
    kind: SERVICE_KIND.VENMO_PAYPAL,
    id: "venmo-paypal",
    name: "Venmo and PayPal",
    description: "Send money to a person’s Venmo or PayPal account.",
    paidRoutes: ["/send-payment"],
    minUsd: 5,
    maxUsd: 1000,
    feeBps: 490,
    minFeeUsd: 1.5,
    needsIdCheck: true,
    suggestedMaxUsd: 50,
    deliveryTime: "~2 minutes once dispatched (after one-time ID check)",
    fulfillmentLabel: "Typically credited ~2 minutes after dispatch",
  },
  {
    kind: SERVICE_KIND.BANK,
    id: "bank",
    name: "Bank payments",
    description: "Pay bills and invoices by bank transfer to US bank accounts.",
    paidRoutes: ["/send-bank-payment"],
    minUsd: 10,
    maxUsd: 50000,
    feeBps: 25,
    minFeeUsd: 1.5,
    needsIdCheck: true,
    suggestedMaxUsd: 200,
    deliveryTime: "1-2 business days (after one-time ID check)",
    fulfillmentLabel: "Typically arrives in 1-2 business days",
  },
  {
    kind: SERVICE_KIND.DEBIT_PAYOUTS,
    id: "debit-payouts",
    name: "Payouts to a debit card",
    description: "Send money to someone’s debit card in dollars, euros or pounds. They get a link to claim it.",
    paidRoutes: ["/get-push-to-card"],
    minUsd: 10,
    maxUsd: 9541.98,
    feeBps: 480,
    minFeeUsd: 1.5,
    needsIdCheck: false,
    suggestedMaxUsd: 50,
    deliveryTime: "Instant claim link; pushed once recipient enters card details",
    fulfillmentLabel: "Claim link ready instantly",
  },
];

export function serviceByKind(kind: number): ServiceInfo | undefined {
  return SERVICES.find((s) => s.kind === kind);
}

export function serviceById(id: string): ServiceInfo | undefined {
  return SERVICES.find((s) => s.id === id);
}

/** The services Laso asks the owner to verify their identity for, once (Subscriptions, Venmo and PayPal, Bank payments). */
export const ID_CHECK_SERVICES: readonly ServiceInfo[] = SERVICES.filter((s) => s.needsIdCheck);

/** The services that need no ID check (US prepaid card, International card, Gift cards, Payouts to a debit card). */
export const NO_ID_CHECK_SERVICES: readonly ServiceInfo[] = SERVICES.filter((s) => !s.needsIdCheck);

function joinNames(list: readonly ServiceInfo[]): string {
  const names = list.map((s) => s.name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The Real-world guardrails note: which services need no ID check and which need a one-time one. */
export const ID_CHECK_NOTE = `${joinNames(NO_ID_CHECK_SERVICES)} need no ID check. ${joinNames(ID_CHECK_SERVICES)} need a one-time ID check with Laso before they can be used.`;

/**
 * What the owner asks the agent to get the one-time Laso ID check link for a service, e.g.
 * "Give me my Laso ID check link for Venmo and PayPal". Subscriptions needs a one-time Laso setup
 * (identity, card issuer, terms), so its message asks for the whole setup. Undefined for services
 * that need no ID check.
 * Only the agent can make the link: Laso signs the owner in as that service's wallet, and only the
 * agent holds its key.
 */
export function idCheckPrompt(kind: number): string | undefined {
  const info = serviceByKind(kind);
  if (!info?.needsIdCheck) return undefined;
  return info.kind === SERVICE_KIND.SUBSCRIPTIONS
    ? `Help me finish my one-time Laso setup for ${info.name}`
    : `Give me my Laso ID check link for ${info.name}`;
}

/**
 * The heading of the note inside a service's card: "One-time Laso setup" for Subscriptions, whose
 * reloadable card needs the identity check, the card issuer linked, and the terms accepted;
 * "One-time ID check with Laso" for the other services that need the ID check. Undefined for
 * services that need no ID check.
 */
export function idCheckHeading(kind: number): string | undefined {
  const info = serviceByKind(kind);
  if (!info?.needsIdCheck) return undefined;
  return info.kind === SERVICE_KIND.SUBSCRIPTIONS ? "One-time Laso setup" : "One-time ID check with Laso";
}

/** Why the ID check is needed for this service, and how the owner starts it. */
export function idCheckExplanation(kind: number, agentName: string): string | undefined {
  const info = serviceByKind(kind);
  if (!info?.needsIdCheck) return undefined;
  const who = agentName.trim() || "your agent";
  if (info.kind === SERVICE_KIND.SUBSCRIPTIONS)
    return `Before Subscriptions can be funded, it needs a one-time Laso setup with three steps: verify your identity, link the card issuer, and share your verification and accept the terms in Laso. This service’s wallet is its own Laso account, and only ${who} can sign in to it, so ${who} starts your setup links and guides you through each step. Copy the message below and send it to ${who}.`;
  return `Laso needs to verify your identity once before it can be used for ${info.name}. This service’s wallet is its own Laso account, and only ${who} holds its key to sign in, so ${who} creates your one-time verification link. Copy the message below and send it to ${who}.`;
}

/** How the agent buys through a service: the owner approves each purchase, some or none. */
export type ServiceMode = "ask" | "auto-up-to" | "auto";

/** The mode a service's limits mean (`autoMaxUsdc` against `maxUsdcPerPurchase`). */
export function serviceMode(s: { maxUsdcPerPurchase: bigint; autoMaxUsdc: bigint }): ServiceMode {
  if (s.autoMaxUsdc === 0n) return "ask";
  if (s.autoMaxUsdc >= s.maxUsdcPerPurchase) return "auto";
  return "auto-up-to";
}
