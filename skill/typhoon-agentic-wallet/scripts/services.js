// The real-world services (Laso products) the owner can let the agent pay for, and the Laso routes
// each one's wallet may use. The guardrails store each allowed service as (kind, wallet, max per
// purchase, max without approval); every service has its own wallet on Base (./evm.js), so the
// destination of a bridge out tells the derive which service it pays for. Once USDC is on a
// service's wallet, only this list decides what it pays at Laso: a route not on it is refused
// before any request is sent. Routes that move money anywhere else (/withdraw,
// /agentWalletTransfer, /fundAgentWallet, …) are on no list.
//
// The same kinds are in the app (app/src/lib/typhoon/core/services.ts).
/** Routes every service wallet may use: sign-in, its own balance, the dashboard link, prices. */
export const COMMON_ROUTES = ["/auth", "/get-account-balance", "/get-auth-link", "/get-pricing", "/get-supported-countries", "/version"];
export const SERVICES = [
    {
        kind: 1,
        id: "usa-card",
        name: "US prepaid card",
        paid: ["/get-card"],
        free: ["/get-card-data", "/refresh-card-data", "/search-merchants"],
        minUsd: 5,
        maxUsd: 1000,
        feeBps: 0,
        minFeeUsd: 0,
    },
    {
        kind: 2,
        id: "intl-card",
        name: "international card",
        paid: ["/order-intl-card"],
        free: ["/get-card-data", "/refresh-card-data", "/search-merchants", "/cancel-intl-order"],
        minUsd: 100,
        maxUsd: 1000,
        feeBps: 380,
        minFeeUsd: 0,
    },
    {
        kind: 3,
        id: "gift-cards",
        name: "gift cards",
        paid: ["/order-gift-card"],
        free: ["/search-gift-cards", "/get-card-data"],
        minUsd: 5,
        maxUsd: 9000,
        feeBps: 480,
        minFeeUsd: 0,
    },
    {
        kind: 4,
        id: "subscriptions",
        name: "subscriptions (reloadable card)",
        paid: ["/fund-card-balance"],
        free: [
            "/create-reloadable-card",
            "/fund-card-from-account-balance",
            "/list-card-transactions",
            "/get-card-data",
            "/refresh-card-data",
            "/search-merchants",
            "/get-card-issuer-status",
            "/start-card-issuer-link",
            "/verify-card-issuer-link",
            "/get-card-issuer-identity",
            "/share-card-issuer-identity",
            "/submit-card-issuer-identity",
            "/get-card-deposit-address",
            "/get-kyc-link",
            "/get-kyc-status",
            // Only to its own Laso balance or its own derived Base wallet w_k: `checkRoute` enforces destination, chain, and token.
            "/withdraw-card-balance",
        ],
        minUsd: 5,
        maxUsd: 10000,
        feeBps: 0,
        minFeeUsd: 0,
    },
    {
        kind: 5,
        id: "venmo-paypal",
        name: "Venmo and PayPal",
        paid: ["/send-payment"],
        free: ["/payment-recipients", "/get-payment-status", "/get-kyc-link", "/get-kyc-status"],
        minUsd: 5,
        maxUsd: 1000,
        feeBps: 490,
        minFeeUsd: 1.5,
    },
    {
        kind: 6,
        id: "bank",
        name: "bank payments",
        paid: ["/send-bank-payment"],
        free: ["/bank-recipients", "/get-kyc-link", "/get-kyc-status"],
        minUsd: 10,
        maxUsd: 50000,
        feeBps: 25,
        minFeeUsd: 1.5,
    },
    {
        kind: 7,
        id: "debit-payouts",
        name: "payouts to a debit card",
        paid: ["/get-push-to-card"],
        free: [],
        minUsd: 10,
        maxUsd: 9541.98,
        feeBps: 480,
        minFeeUsd: 1.5,
    },
];
export function serviceByKind(kind) {
    return SERVICES.find((s) => s.kind === kind);
}
export function serviceById(id) {
    const s = SERVICES.find((x) => x.id === id);
    if (!s)
        throw new Error(`unknown service "${id}" (${SERVICES.map((x) => x.id).join(", ")})`);
    return s;
}
/** The service that sells through a paid route. */
export function serviceOfPaidRoute(path) {
    return SERVICES.find((s) => s.paid.includes(path));
}
/** "ask", "auto-up-to" or "auto": what the owner's limits for the service mean. */
export function serviceMode(s) {
    if (s.autoMaxUsdc === 0n)
        return "ask";
    if (s.autoMaxUsdc >= s.maxUsdcPerPurchase)
        return "auto";
    return "auto-up-to";
}
export class ServiceRouteError extends Error {
    constructor(service, path, why) {
        super(`TY_SERVICE_ROUTE: the ${service.name} wallet may not use Laso's ${path}${why ? ` (${why})` : ""}`);
        this.name = "ServiceRouteError";
        this.code = "TY_SERVICE_ROUTE";
        this.final = true;
        this.charged = false;
    }
}
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const WITHDRAW_CHAIN_KEY_RE = /^(chain|network|chain_?id|destination_?network|destination_?chain)$/i;
const WITHDRAW_TOKEN_KEY_RE = /^(token|currency|asset|coin|symbol)$/i;
const WITHDRAW_DEST_KEY_RE = /^(?:destination|address|recipient|wallet|target|payout|solana)(?:$|[_A-Z]|.*)|^to(?:$|[_]|Address$|Wallet$)|.*(?:destination|address|recipient|wallet|target)$/i;
const BASE_USDC_LOWER = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";

function collectEntries(part, out = []) {
    if (!part || typeof part !== "object")
        return out;
    if (Array.isArray(part)) {
        for (const item of part)
            collectEntries(item, out);
        return out;
    }
    for (const [k, v] of Object.entries(part)) {
        out.push([k, v]);
        if (v && typeof v === "object")
            collectEntries(v, out);
    }
    return out;
}

/** Refuses a Laso request a service's wallet may not make (before anything is sent). */
export function checkRoute(service, path, { paid = false, body, query, wallet, derivedWallet } = {}) {
    const allowed = paid ? service.paid : [...COMMON_ROUTES, ...service.free, ...service.paid];
    if (!allowed.includes(path))
        throw new ServiceRouteError(service, path, paid ? "not a purchase of this service" : undefined);
    // Withdrawal routes may only return funds to the service's own Laso balance (destination omitted)
    // or to the service's own derived Base wallet w_k, strictly on Base in USDC.
    if (path === "/withdraw-card-balance" || path === "/withdraw") {
        const ownWallet = wallet ?? derivedWallet;
        const entries = [...collectEntries(body), ...collectEntries(query)];
        for (const [key, value] of entries) {
            if (WITHDRAW_CHAIN_KEY_RE.test(key)) {
                const norm = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim().toLowerCase() : "";
                if (norm !== "base" && norm !== "8453" && norm !== "eip155:8453")
                    throw new ServiceRouteError(service, path, "only Base network is allowed");
            }
            else if (WITHDRAW_TOKEN_KEY_RE.test(key)) {
                const norm = typeof value === "string" ? value.trim().toLowerCase() : "";
                if (norm !== "usdc" && norm !== BASE_USDC_LOWER)
                    throw new ServiceRouteError(service, path, "only USDC is allowed");
            }
            else if (WITHDRAW_DEST_KEY_RE.test(key)) {
                if (typeof ownWallet !== "string" || !EVM_ADDRESS_RE.test(ownWallet))
                    throw new ServiceRouteError(service, path, "only back to its own Laso balance or own Base wallet");
                if (typeof value !== "string" || !EVM_ADDRESS_RE.test(value) || value.toLowerCase() !== ownWallet.toLowerCase())
                    throw new ServiceRouteError(service, path, "only back to its own Laso balance or own Base wallet");
            }
        }
    }
}
