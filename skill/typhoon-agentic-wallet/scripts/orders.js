// Real-world orders through Laso, funded just in time from the vault: each order is a file in the
// agent's config folder (orders/<id>.json, mode 600, never card data) that records its last step,
// so running the same order again continues where it stopped and never pays twice.
//
//   new ─quote→ quoted ─(owner's approval needed)→ awaiting-approval ─approved→ quoted
//                 │ ─(service wallet short)→ funding ─bridge reserved→ funding-reserved
//                 │                              └─bridge sent→ bridging ─USDC arrived→ funded
//                 └─(enough USDC already on the service wallet)─────────────────────→ funded
//   funded ─authorization kept, then sent→ paying ─Laso answered→ paid ─card ready→ ready
//
// Every order is for one real-world service (./services.js), paid from that service's wallet on
// Base. Before anything is bridged, `deps.clear` checks the owner's rules for it: the service on,
// within its max per purchase, and, above what the agent may buy on its own, an approval of the
// owner's for this very order (its intent hash). The guardrails derive enforces the same inside
// the bridge's proof, and marks the approval used.
//
// Never twice: before a payment is sent, its EIP-3009 nonce is saved. If the answer is lost, the
// next run asks USDC on Base whether that authorization was used (`authorizationState`). Used: the
// order was paid, and its card is looked up. Unused: it waits until the authorization expired
// (`validBefore`: the challenge's timeout, at most ten minutes), so Laso can no longer submit it,
// and only then pays again.
//
// What is bridged: the shortfall S = price − USDC on the service wallet, plus Circle's fee cap, so
// at least S arrives (Circle keeps at most the cap). The guardrails derive counts the bridged
// amount: the owner's "max per purchase" covers the purchase and Circle's fee.
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { LASO, LasoError } from "./laso.js";
import { usdcText } from "./evm.js";
/** The Laso products an order can buy, with the route that sells each and its service's kind. */
export const PRODUCTS = {
    usa: { path: "/get-card", label: "US prepaid card", kind: 1 },
    intl: { path: "/order-intl-card", label: "international prepaid card", kind: 2 },
    gift: { path: "/order-gift-card", label: "gift card", kind: 3 },
    "reloadable-fund": { path: "/fund-card-balance", label: "reloadable card top-up", kind: 4 },
    venmo: { path: "/send-payment", label: "Venmo payment", kind: 5 },
    paypal: { path: "/send-payment", label: "PayPal payment", kind: 5 },
    bank: { path: "/send-bank-payment", label: "bank payment (ACH)", kind: 6 },
    push: { path: "/get-push-to-card", label: "payout to a debit card", kind: 7 },
};
/** States in which an order is still running: no other order of its service starts meanwhile. */
const RUNNING = new Set(["quoted", "awaiting-approval", "funding", "funding-reserved", "funding-unconfirmed", "bridging", "funded", "paying"]);
const writePrivate = (path, text) => {
    writeFileSync(path, text, { mode: 0o600 });
    chmodSync(path, 0o600);
};
/** The agent's orders, ledger and frozen services, in its private config folder. */
export class OrderBook {
    constructor(dir) {
        this.dir = dir;
        this.ordersDir = join(dir, "orders");
    }
    ensure() {
        mkdirSync(this.ordersDir, { recursive: true, mode: 0o700 });
    }
    newId() {
        return `ord_${randomBytes(6).toString("hex")}`;
    }
    path(id) {
        if (!/^ord_[0-9a-f]{12}$/.test(id))
            throw new Error(`"${id}" is not an order id (ord_ and 12 hex digits)`);
        return join(this.ordersDir, `${id}.json`);
    }
    load(id) {
        const path = this.path(id);
        if (!existsSync(path))
            throw new LasoError("ORDER_NOT_FOUND", `no order ${id}`, { final: true });
        return JSON.parse(readFileSync(path, "utf8"));
    }
    save(order) {
        this.ensure();
        writePrivate(this.path(order.id), JSON.stringify(order, null, 2));
    }
    all() {
        if (!existsSync(this.ordersDir))
            return [];
        return readdirSync(this.ordersDir)
            .filter((f) => /^ord_[0-9a-f]{12}\.json$/.test(f))
            .map((f) => JSON.parse(readFileSync(join(this.ordersDir, f), "utf8")))
            .sort((a, b) => a.createdAt - b.createdAt);
    }
    /** Running orders (of one service's wallet, when `kind` is given). */
    running(kind) {
        return this.all().filter((o) => RUNNING.has(o.state) && (kind === undefined || PRODUCTS[o.product]?.kind === kind));
    }
    /** Services frozen back to "ask every time" by a charge the agent did not expect (kind → why). */
    frozen() {
        const path = join(this.dir, "frozen.json");
        try {
            return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
        }
        catch {
            return {};
        }
    }
    freeze(kind, why) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        writePrivate(join(this.dir, "frozen.json"), JSON.stringify({ ...this.frozen(), [kind]: { at: new Date().toISOString(), why } }, null, 2));
    }
    unfreeze(kind) {
        const all = this.frozen();
        if (!(kind in all))
            return;
        delete all[kind];
        writePrivate(join(this.dir, "frozen.json"), JSON.stringify(all, null, 2));
    }
    /** One line per event: what was bought, for how much, and the transactions that paid for it. */
    record(entry) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        const path = join(this.dir, "ledger.jsonl");
        appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
        chmodSync(path, 0o600);
    }
    ledger() {
        const path = join(this.dir, "ledger.jsonl");
        if (!existsSync(path))
            return [];
        return readFileSync(path, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    }
}
/** What a paid answer says, without its secrets (card numbers, codes, tokens are never kept). */
export function resultOf(product, answer) {
    const b = answer.body ?? {};
    const base = answer.baseTransaction ? { baseTransaction: answer.baseTransaction } : {};
    switch (product) {
        case "usa": {
            const c = b.card ?? {};
            const last4 = c.card_details?.card_number ? String(c.card_details.card_number).slice(-4) : c.last4 ?? undefined;
            return { ...base, cardId: c.card_id, usdAmount: c.usd_amount, status: c.status, ...(last4 ? { last4 } : {}) };
        }
        case "intl": {
            const c = b.intl_card_order ?? {};
            return { ...base, cardId: c.card_id, usdAmount: c.on_card_usd_amount, chargedUsd: c.charged_usd_amount, status: c.status, message: b.message };
        }
        case "gift": {
            const g = b.gift_card ?? {};
            return { ...base, cardId: g.card_id, amount: g.amount, currency: g.currency, status: g.status };
        }
        case "venmo":
        case "paypal":
            return b.kyc_required
                ? { ...base, kycRequired: true, kycUrl: b.kyc_url, message: b.message }
                : { ...base, paymentId: b.payment_id, state: b.state, message: b.message };
        case "bank": {
            const p = b.bank_payment ?? {};
            return { ...base, payoutId: p.payout_id, amount: p.amount, fee: p.fee_amount, charged: p.charged_amount, state: p.state, to: p.destination ? { name: p.destination.name, bank: p.destination.bank_name, accountLast4: p.destination.account_number_last4 } : undefined };
        }
        case "reloadable-fund":
            return { ...base, topUpId: b.top_up_id, status: b.status, fundedUsd: b.funded_usd };
        case "push":
            // The redemption link is where the recipient enters their debit card: a secret, kept
            // only in the answer printed once (never in the order file).
            return { ...base, amount: b.amount, currency: b.currency, message: b.message };
        default:
            return base;
    }
}
const serial = (value) => JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v)));
/**
 * Runs an order from its saved step to the end (or to the step that must wait). `deps`:
 *   laso, base (BaseReader), wallet (the service wallet's address), save(order), record(entry),
 *   bridgePlan(needed) → { amount, maxFee } (what bridging `needed` takes),
 *   clear(order, { price, bridge }) → { cap } (the owner's rules for this purchase; throws when
 *     they refuse it, or with APPROVAL_NEEDED after saving the order as awaiting-approval),
 *   fund(needed, cap) → bridge summary (throws with `.bridge` when reserved but not sent),
 *   release(reservation) → bridge summary, findPaid(order) → result | undefined,
 *   paid(order) (after it is paid), now(), sleep(ms), arrivalTimeoutMs.
 */
export async function runOrder(order, deps) {
    const now = deps.now ?? (() => Date.now());
    const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const step = (state, patch = {}) => {
        Object.assign(order, patch, { state, updatedAt: now() });
        deps.save(order);
    };
    for (let rounds = 0; rounds < 12; rounds++) {
        switch (order.state) {
            case "new": {
                const q = await deps.laso.quote(order.path, order.query);
                const price = BigInt(q.requirement.amount);
                if (order.maxPrice !== undefined && price > BigInt(order.maxPrice)) {
                    step("failed", { error: { code: "LASO_PRICE_UNEXPECTED" } });
                    throw new LasoError("LASO_PRICE_UNEXPECTED", `Laso quoted $${usdcText(price)}, above the most expected for this (${usdcText(BigInt(order.maxPrice))}); nothing was paid`, { final: true, charged: false });
                }
                step("quoted", { price: price.toString() });
                break;
            }
            case "quoted":
            case "awaiting-approval": {
                const price = BigInt(order.price);
                const had = await deps.base.usdcBalance(deps.wallet);
                const needed = had >= price ? 0n : price - had;
                const plan = needed > 0n ? await deps.bridgePlan(needed) : undefined;
                // The owner's rules (service on, max per purchase, approval): before anything moves.
                const { cap } = await deps.clear(order, { price, bridge: plan, step });
                if (needed === 0n) {
                    step("funded", { funding: { needed: "0", had: had.toString() } });
                    break;
                }
                step("funding", { funding: { needed: needed.toString(), had: had.toString() } });
                try {
                    const bridge = await deps.fund(needed, cap);
                    step("bridging", { funding: { ...order.funding, bridge: serial(bridge) } });
                }
                catch (error) {
                    if (error?.bridge?.reservation)
                        step("funding-reserved", { funding: { ...order.funding, bridge: serial(error.bridge) } });
                    else if (error?.name === "TransactionUnconfirmedError")
                        step("funding-unconfirmed", { funding: { ...order.funding, unconfirmed: error.transactionHash } });
                    else
                        step("quoted", { funding: undefined });
                    throw error;
                }
                break;
            }
            case "funding-reserved": {
                const bridge = await deps.release(order.funding.bridge.reservation);
                step("bridging", { funding: { ...order.funding, bridge: { ...order.funding.bridge, ...serial(bridge), reserved: undefined, retry: undefined } } });
                break;
            }
            case "funding-unconfirmed":
                throw new LasoError("FUNDING_UNCONFIRMED", `the bridge's first transaction (${order.funding.unconfirmed}) was sent but its result could not be read. Check it on a Starknet explorer: if it succeeded, the USDC is reserved in the vault for this transfer; then run \`typhoon-agent card cancel --order ${order.id}\` and start a new order (it only bridges what is still missing)`, { final: true });
            case "funding":
                // The process stopped while bridging, before the reservation could be saved.
                throw new LasoError("FUNDING_INTERRUPTED", `this order stopped while bridging. Check the vault's status (typhoon-agent status) and the service wallet (typhoon-agent wallets); then cancel this order (typhoon-agent card cancel --order ${order.id}) and start a new one: it only bridges what the service wallet still lacks`, { final: true });
            case "bridging": {
                const price = BigInt(order.price);
                const deadline = now() + (deps.arrivalTimeoutMs ?? 30 * 60_000);
                for (;;) {
                    const held = await deps.base.usdcBalance(deps.wallet);
                    if (held >= price) {
                        step("funded", { funding: { ...order.funding, arrived: held.toString() } });
                        break;
                    }
                    if (now() > deadline) {
                        throw new LasoError("SERVICE_WALLET_WAITING", `the bridged USDC has not reached the service wallet yet ($${usdcText(held)} of $${usdcText(price)} there). Circle usually takes seconds to minutes; run the same command again to keep waiting (nothing is bridged twice)`, { final: false });
                    }
                    await sleep(deps.pollMs ?? 5_000);
                }
                break;
            }
            case "funded": {
                if (deps.checkAlreadyFunded) {
                    const existing = await deps.checkAlreadyFunded(order);
                    if (existing) {
                        step("paid", { result: existing, paidAt: now() });
                        deps.record?.(ledgerEntry(order));
                        deps.paid?.(order);
                        break;
                    }
                }
                // A fresh quote: the authorization's five minutes start now.
                const q = await deps.laso.quote(order.path, order.query);
                const price = BigInt(q.requirement.amount);
                if (price !== BigInt(order.price)) {
                    if (order.maxPrice !== undefined && price > BigInt(order.maxPrice))
                        throw new LasoError("LASO_PRICE_UNEXPECTED", `Laso now quotes $${usdcText(price)}; nothing was paid`, { final: true, charged: false });
                    step("quoted", { price: price.toString() });
                    break;
                }
                const payment = deps.laso.authorize(q);
                step("paying", { payment: { nonce: payment.authorization.nonce, validBefore: payment.authorization.validBefore, value: payment.authorization.value } });
                try {
                    const answer = await deps.laso.pay(order.path, order.query, payment);
                    step("paid", { result: resultOf(order.product, answer), paidAt: now() });
                    deps.record?.(ledgerEntry(order));
                    deps.paid?.(order);
                    // Shown once, never saved: the payout's link for its recipient.
                    if (order.product === "push" && answer.body?.redemption_url)
                        Object.defineProperty(order, "redemptionUrl", { value: answer.body.redemption_url, enumerable: false, writable: true });
                }
                catch (error) {
                    if (error instanceof LasoError && error.charged === false)
                        step("funded", { payment: undefined, error: { code: error.code, reason: error.message } });
                    throw error;
                }
                break;
            }
            case "paying": {
                const used = await deps.base.authorizationUsed(deps.wallet, order.payment.nonce);
                if (used) {
                    const found = await deps.findPaid?.(order);
                    if (found) {
                        step("paid", { result: found, paidAt: now() });
                        deps.record?.(ledgerEntry(order));
                        deps.paid?.(order);
                    }
                    else {
                        step("paid-unlinked", { paidAt: now() });
                        deps.record?.(ledgerEntry(order));
                        deps.paid?.(order);
                        throw new LasoError("ORDER_PAID_UNLINKED", `the service wallet paid Laso for this order, but which ${PRODUCTS[order.product].label} it bought could not be matched. List them with \`typhoon-agent card list\`; nothing will be paid again for this order`, { final: true });
                    }
                    break;
                }
                // Not used. Once it has expired Laso can no longer submit it: then it is safe to pay again.
                const expires = Number(order.payment.validBefore) * 1000 + 15_000;
                if (now() < expires) {
                    const wait = expires - now();
                    if (wait > (deps.maxExpiryWaitMs ?? 6 * 60_000))
                        throw new LasoError("PAYMENT_PENDING", `the last payment for this order may still be submitted by Laso until ${new Date(expires).toISOString()}; run the same command again after that`, { final: false });
                    await sleep(wait);
                    if (await deps.base.authorizationUsed(deps.wallet, order.payment.nonce))
                        break; // paid after all: handled on the next round
                }
                step("funded", { payment: undefined });
                break;
            }
            case "paid": {
                if (order.product !== "usa" || order.result?.status === "ready" || !order.result?.cardId) {
                    step("done");
                    return order;
                }
                const deadline = now() + (deps.readyTimeoutMs ?? 2 * 60_000);
                for (;;) {
                    const card = await deps.laso.call("GET", "/get-card-data", { query: { card_id: order.result.cardId } });
                    const last4 = card?.card_details?.card_number ? String(card.card_details.card_number).slice(-4) : card?.last4 ?? order.result.last4;
                    if (card?.status === "ready") {
                        step("done", { result: { ...order.result, status: "ready", ...(last4 ? { last4 } : {}), balance: card.card_details?.available_balance } });
                        return order;
                    }
                    if (now() > deadline) {
                        step("done", { result: { ...order.result, status: card?.status ?? order.result.status } });
                        return order;
                    }
                    await sleep(deps.readyPollMs ?? 2_500);
                }
            }
            case "done":
            case "paid-unlinked":
            case "failed":
            case "cancelled":
                return order;
            default:
                throw new Error(`order ${order.id} is in an unknown state "${order.state}"`);
        }
    }
    throw new LasoError("ORDER_STUCK", `order ${order.id} did not finish (state ${order.state}); run the same command again`, { final: false });
}
/** The ledger line of a paid order. */
export function ledgerEntry(order) {
    const b = order.funding?.bridge;
    return {
        at: new Date(order.paidAt ?? Date.now()).toISOString(),
        type: "purchase",
        order: order.id,
        product: order.product,
        amount: order.amountText,
        chargedUsdc: order.price,
        ...(order.result?.cardId ? { cardId: order.result.cardId } : {}),
        ...(order.result?.last4 ? { last4: order.result.last4 } : {}),
        ...(order.result?.paymentId ? { paymentId: order.result.paymentId } : {}),
        ...(order.result?.payoutId ? { payoutId: order.result.payoutId } : {}),
        ...(order.result?.baseTransaction ? { baseTransaction: order.result.baseTransaction } : {}),
        ...(b ? { bridged: b.amount, circleFeeCap: b.maxFee, reserveTransaction: b.reserveTransaction, releaseTransaction: b.transactionHash } : {}),
        ...(order.merchant ? { merchant: order.merchant } : {}),
        ...(order.category ? { category: order.category } : {}),
        ...(order.approval ? { approvedUsdc: order.approval.maxUsdc } : {}),
    };
}
/** A USA card the service wallet bought for `order`: same amount, bought after it started, not another order's. */
export async function findUsaCard(laso, order, takenIds) {
    const listed = await laso.call("GET", "/get-card-data", { query: { card_type: LASO.CARD_TYPES.usa } });
    const cards = Array.isArray(listed?.cards) ? listed.cards : [];
    const amount = Number(order.query.amount);
    const since = order.createdAt / 1000 - 120;
    const match = cards
        .filter((c) => Number(c.usd_amount) === amount && Number(c.timestamp ?? 0) / (Number(c.timestamp) > 1e12 ? 1000 : 1) >= since && !takenIds.has(c.card_id))
        .sort((a, b) => Number(b.timestamp ?? 0) - Number(a.timestamp ?? 0))[0];
    return match ? { cardId: match.card_id, usdAmount: match.usd_amount, status: match.status, ...(match.last4 ? { last4: match.last4 } : {}) } : undefined;
}
/** The ledger as CSV, one row per purchase or top-up, with its notes merged in. */
export function ledgerCsv(entries) {
    const notes = new Map();
    for (const e of entries.filter((e) => e.type === "note"))
        notes.set(e.order, { ...(notes.get(e.order) ?? {}), ...e });
    const cols = ["date", "type", "order", "product", "payee", "amount_usd", "charged_usdc", "bridged_usdc", "circle_fee_cap_usdc", "category", "reference", "card_last4", "reserve_tx", "release_tx", "base_tx"];
    const q = (v) => (v === undefined || v === null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const units = (v) => (v === undefined ? "" : usdcText(BigInt(v)));
    const rows = entries
        .filter((e) => e.type !== "note")
        .map((e) => {
        const n = notes.get(e.order) ?? {};
        return [e.at, e.type, e.order, e.product, n.merchant ?? e.merchant, e.amount, units(e.chargedUsdc), units(e.bridged), units(e.circleFeeCap), n.category ?? e.category, n.reference, e.last4, e.reserveTransaction, e.releaseTransaction, e.baseTransaction].map(q).join(",");
    });
    return [cols.join(","), ...rows].join("\n");
}
