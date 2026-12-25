// Real-world payments: the commands that buy prepaid cards, gift cards, subscriptions and payouts
// from Laso with the vault's USDC, bridged just in time to the wallet on Base of the service the
// purchase is for (./evm.js, ./laso.js, ./orders.js, ./services.js).
//
//   typhoon-agent wallets                            (the services your human turned on, their wallets and rules)
//   typhoon-agent approvals --service <id>           (your human's approvals for a service's purchases)
//   typhoon-agent shop check --merchant <name> [--card usa|intl|reloadable]
//   typhoon-agent card buy --amount <USD> [--intl] [--digital] --merchant <shop> --link <product page> [--cart <what is in it>] [--why <text>] | card buy --order <id>
//   typhoon-agent card show [--type usa|intl|reloadable] [--id <card id>] [--order <id>]   (number, expiry, CVV: for one checkout)
//   typhoon-agent card pipe [same flags] -- <program> [args]   (the same details as JSON on the program's stdin, never printed)
//   typhoon-agent card list [--type usa|intl|reloadable] | card balance --id <card id> [--type usa|intl]
//   typhoon-agent card record --order <id> [--merchant <name>] [--ref <shop's order number>] [--category <c>] [--note <text>]
//   typhoon-agent card cancel --order <id>
//   typhoon-agent orders
//   typhoon-agent giftcard search --q <brand> [--country <CC>] | buy --id <product> --amount <face value> [--country <CC>] [--max-usd <USD>] [--why <text>] | show --id <card id>
//   typhoon-agent reloadable setup [--email <email>|--phone <phone>] [--code <6-digits> --consent] [--holder-ip <ip>] [--fields <json>]
//   typhoon-agent reloadable balance | reloadable status
//   typhoon-agent reloadable plan --amount <bill> [--currency <CUR>] [--margin <percent>] --merchant <name>   (how to pay a bill; moves nothing)
//   typhoon-agent reloadable billing [--address <text>]   (the billing address shops check the reloadable card against)
//   typhoon-agent reloadable fund --amount <USD> --merchant <subscription> [--why <text>] [--create [--new-card]] [--reusable|--single-use] [--from-laso-balance]
//   typhoon-agent reloadable fund-from-balance --amount <USD> [--create] [--reusable|--single-use]
//   typhoon-agent reloadable create --amount <USD> [--reusable|--single-use]
//   typhoon-agent reloadable withdraw (--all | --amount <USD>) [--card <id>] [--to-laso-balance]
//   typhoon-agent subscriptions check               (the reloadable card's charges against the subscriptions bought)
//   typhoon-agent payout --platform venmo|paypal --to <phone|email> --first <name> --last <name> --amount <USD> [--why <text>]
//   typhoon-agent payout-status --id <payment id> | payout-recipients --platform venmo|paypal
//   typhoon-agent pay-bill --destination <id> --amount <USD> [--why <text>] | bank-recipients
//   typhoon-agent push --amount <face value> [--currency USD|EUR|GBP] [--max-usd <USD>] --to <who> [--why <text>]
//   typhoon-agent laso-link --service <id> [--kyc]
//   typhoon-agent ledger [--csv] | profile
//
// Money only leaves the vault through a bridge out to a service's wallet, which the guardrails
// derive checks inside the proof: the service turned on by the owner, at most its max per purchase,
// and above what the agent may buy on its own, an approval the owner's key signed for it. Each
// wallet uses only its service's Laso routes (./services.js). The owner's delivery address and
// receipt email come from the owner-signed guardrails (`profile`): the agent cannot change them.
import { approvalLink, intentHash, shortText } from "./approvals.js";
import { checkProductPage } from "./product-page.js";
import { CardNotes, DETAIL_TYPES, afterTopUp, centsUp, checkoutDetails, findCard, listCards, moneyOf, pipeCard, planBill, readCard, usdRate, waitForCredit } from "./cards.js";
import { BaseReader, BASE, evmAddressOf, lasoSeedOf, serviceWalletKey, usdcText, usdcUnits } from "./evm.js";
import { Laso, LasoError, LasoSessionFile, LASO } from "./laso.js";
import { OrderBook, PRODUCTS, findUsaCard, ledgerCsv, runOrder } from "./orders.js";
import { assertReloadableReady, checkReloadableAlreadyFunded, fundReloadableFromAccountBalance, readReloadableBalance, runReloadableSetup, tryAutoFundFromLasoBalance, waitAndCreateReloadableCard, withdrawReloadableBalance } from "./reloadable.js";
import { SERVICES, ServiceRouteError, serviceByKind, serviceById, serviceMode } from "./services.js";
export const SHOP_COMMANDS = new Set(["wallets", "card-wallet", "approvals", "shop", "card", "orders", "giftcard", "payout", "payout-status", "payout-recipients", "pay-bill", "bank-recipients", "reloadable", "subscriptions", "push", "laso-link", "ledger", "profile"]);
const TELL_HUMAN_SETUP = "To let me buy things for you in the real world, open the Typhoon app, go to Agents, choose me, click \"Download setup file\" and tell me when it's downloaded.";
/** How long a rerun of an order waits for the owner's approval before it stops (it can run again). */
const APPROVAL_WAIT_MS = 10 * 60_000;
const APPROVAL_POLL_MS = 10_000;
/** The delivery address as the approval shows it: its lines kept, spaces tidied. */
const shortAddress = (a) => a.trim().split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
function optionalFlag(args, name) {
    const i = args.indexOf(`--${name}`);
    if (i < 0)
        return undefined;
    if (i + 1 >= args.length)
        throw new Error(`missing a value for --${name}`);
    return args[i + 1];
}
function flag(args, name) {
    const v = optionalFlag(args, name);
    if (v === undefined)
        throw new Error(`missing --${name}`);
    return v;
}
const hasFlag = (args, name) => args.includes(`--${name}`);
/** Dollars as Laso's `amount` takes them ("24.99"), checked against the product's range. */
function dollars(args, name, min, max, whole = false) {
    const units = usdcUnits(flag(args, name));
    if (units < BigInt(Math.round(min * 100)) * 10000n || units > BigInt(Math.round(max * 100)) * 10000n)
        throw new Error(`--${name} must be between $${min} and $${max}`);
    if (whole && units % 1000000n !== 0n)
        throw new Error(`--${name} must be a whole number of dollars`);
    return { units, text: usdcText(units).replace(/\.00$/, "") };
}
/** The most an order may cost: its amount plus Laso's published fee (rate, minimum), and a cent. */
const withFee = (units, bps, minFee = 0n) => {
    const fee = (units * BigInt(bps) + 9999n) / 10000n;
    return units + (fee > minFee ? fee : minFee) + 10000n;
};
/** Up to the next cent. */
const upToCent = (units) => ((units + 9999n) / 10000n) * 10000n;
/** The card types Laso's `card_type` takes, and the service whose wallet holds each. */
const CARD_KINDS = { usa: 1, intl: 2, reloadable: 4, gift: 3 };
const cardTypeOf = (name, fallback = "usa") => {
    const type = LASO.CARD_TYPES[name ?? fallback];
    if (!type)
        throw new Error(`unknown card type "${name}" (usa, intl, reloadable, gift)`);
    return { type, kind: CARD_KINDS[name ?? fallback] };
};
/** What `card list` shows of a card: never its number, CVV or codes. */
const cardSummary = (c) => ({
    cardId: c.card_id,
    type: c.card_type,
    usdAmount: c.usd_amount,
    status: c.status,
    ...(c.last4 ? { last4: c.last4 } : c.card_details?.card_number ? { last4: String(c.card_details.card_number).slice(-4) } : {}),
    ...(c.card_details?.available_balance !== undefined ? { balance: c.card_details.available_balance } : {}),
    ...(c.timestamp_readable ? { bought: c.timestamp_readable } : {}),
    ...(c.expiry ? { expiry: c.expiry } : {}),
    ...(c.balance !== undefined && c.balance !== null ? { balance: c.balance } : {}),
    ...(c.reusable !== undefined ? { reusable: c.reusable } : {}),
});
const walletHex = (w) => `0x${BigInt(w).toString(16).padStart(40, "0")}`;
/** Whether a charge's merchant is one the agent bought a subscription for ("NETFLIX.COM" ~ "Netflix"). */
export function merchantMatches(charged, expected) {
    const norm = (t) => String(t ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const a = norm(charged);
    if (!a)
        return false;
    return expected.some((e) => {
        const b = norm(e);
        return b.length >= 3 && (a.includes(b) || b.includes(a));
    });
}
/**
 * `ctx` (from ./cli.js): env(name, required), print(value, { reveal }), failureOf(error), configDir,
 * realWorld() → { services, profile } (the owner's rules, decrypted), approvals(rule, value,
 * intentHash) → { usable, mine } (as the derive sees them), bridgePlan(needed) → { amount, maxFee },
 * fundWallet(needed, wallet, cap) and releaseReservation(reservation) (both run the bridge out),
 * mainnet() (refuses another chain), vault (its address), appUrl (the app, for approval links).
 */
export async function shopCommand(command, args, ctx) {
    const seedText = ctx.env("TYPHOON_LASO_SEED", false);
    if (!seedText) {
        throw Object.assign(new LasoError("LASO_SEED_MISSING", "this agent has no wallets for real-world purchases yet (TYPHOON_LASO_SEED is not in its setup file)", { final: true }), { tellHuman: TELL_HUMAN_SETUP });
    }
    const seed = lasoSeedOf(seedText);
    const walletOf = (service) => {
        const privateKey = serviceWalletKey(seed, service.kind);
        return { privateKey, address: evmAddressOf(privateKey) };
    };
    const lasoUrl = ctx.env("TYPHOON_LASO_URL", false) || LASO.URL;
    const lasoFor = (service) => {
        const { privateKey, address } = walletOf(service);
        return new Laso({ privateKey, service, session: new LasoSessionFile(ctx.configDir, address), url: lasoUrl });
    };
    const base = new BaseReader(ctx.env("TYPHOON_BASE_RPC_URL", false) || BASE.PUBLIC_RPC);
    const book = new OrderBook(ctx.configDir);
    const notes = new CardNotes(ctx.configDir);
    const lasoOf = (type) => lasoFor(serviceByKind(CARD_KINDS[type]));
    const [sub, ...rest] = args;
    const print = ctx.print;
    let rulesRead;
    const rules = () => (rulesRead ??= ctx.realWorld());
    /** The owner's rule for a service, for this agent's wallet of it; undefined when it is off. */
    const ruleOf = async (service) => {
        const { services } = await rules();
        const wallet = BigInt(walletOf(service).address);
        return services.find((s) => s.kind === service.kind && s.wallet === wallet);
    };
    /** What the owner sees in the approval: the product, the shop or payee, the agent's reason. */
    const describe = (order) => {
        const label = PRODUCTS[order.product].label;
        const what = `${label[0].toUpperCase()}${label.slice(1)}, ${order.product === "push" && order.query.currency && order.query.currency !== "USD" ? `${order.amountText} ${order.query.currency}` : `$${order.amountText}`}${order.payee ? ` to ${order.payee}` : ""}`;
        const where = [order.merchant, order.cart].filter(Boolean).join(" · ");
        return { what: shortText(what), ...(where ? { where: shortText(where) } : {}), ...(order.why ? { note: shortText(order.why) } : {}), ...(order.link ? { link: order.link, ...(order.linkImage ? { image: order.linkImage } : {}) } : {}), ...(order.ship ? { ship: order.ship } : {}), ...(order.digital ? { digital: true } : {}) };
    };
    /**
     * The owner's rules for an order of `service`, before anything is bridged: the service on, the
     * purchase within its max, and above what the agent may buy on its own (or while the service is
     * frozen), the owner's approval of this order. Returns the most the bridge may carry.
     */
    const clearFor = (service) => async (order, { price, bridge, step }) => {
        const rule = await ruleOf(service);
        if (!rule) {
            step("failed", { error: { code: "TY_SERVICE_OFF" } });
            throw Object.assign(new LasoError("TY_SERVICE_OFF", `your human has not turned on ${service.name} for you; nothing was paid`, { final: true, charged: false }), {
                tellHuman: `To let me pay for ${service.name}, open the Typhoon app, go to Guardrails > Real-world, turn on "${service.name}", set its limits and save.`,
            });
        }
        // What this purchase costs the vault: the bridge (the purchase, less what the wallet already
        // holds, plus Circle's fee cap), never less than the purchase itself.
        const value = bridge && bridge.amount > price ? bridge.amount : price;
        if (value > rule.maxUsdcPerPurchase) {
            step("failed", { error: { code: "TY_SERVICE_MAX_PER_PURCHASE" } });
            throw new LasoError("TY_SERVICE_MAX_PER_PURCHASE", `this costs $${usdcText(value)} with fees, above the $${usdcText(rule.maxUsdcPerPurchase)} your human allows per purchase of ${service.name}; nothing was paid`, { final: true, charged: false });
        }
        const frozen = book.frozen()[service.kind];
        if (!frozen && value <= rule.autoMaxUsdc)
            return { cap: rule.autoMaxUsdc };
        // The owner's approval of this very order: its intent (the order, what, where, why, the most).
        let intent = order.intent && BigInt(order.intent.maxUsdc) >= value ? order.intent : undefined;
        if (!intent) {
            let most = upToCent(value + (bridge ? bridge.maxFee : 0n));
            if (most > rule.maxUsdcPerPurchase)
                most = rule.maxUsdcPerPurchase;
            intent = { kind: service.kind, maxUsdc: most.toString(), order: order.id, ...describe(order) };
        }
        const hash = intentHash({ ...intent, maxUsdc: BigInt(intent.maxUsdc) });
        const deadline = Date.now() + (order.state === "awaiting-approval" ? APPROVAL_WAIT_MS : 0);
        for (;;) {
            const { mine } = await ctx.approvals(rule, value, hash);
            if (mine && value <= mine.maxUsdc) {
                step("quoted", { intent, approval: { maxUsdc: mine.maxUsdc.toString(), expiresAt: mine.expiresAt.toString(), n: mine.n.toString() } });
                return { cap: mine.maxUsdc };
            }
            if (Date.now() >= deadline)
                break;
            await new Promise((r) => setTimeout(r, APPROVAL_POLL_MS));
        }
        step("awaiting-approval", { intent });
        const link = approvalLink(ctx.appUrl, { vault: BigInt(ctx.vault), intent: { ...intent, maxUsdc: BigInt(intent.maxUsdc) } });
        const why = frozen ? `${service.name} is back to "ask me every time" after a charge I did not expect (${frozen.why})` : serviceMode(rule) === "ask" ? `your human asked to approve every purchase of ${service.name}` : `it is above the $${usdcText(rule.autoMaxUsdc)} you may spend on ${service.name} on your own`;
        throw Object.assign(new LasoError("APPROVAL_NEEDED", `this purchase needs your human's approval (${why}). Send them the link, then run the same command again: it waits up to ${APPROVAL_WAIT_MS / 60_000} minutes for the approval`, { final: false, charged: false }), {
            approvalLink: link,
            ...(order.link ? { productPage: { link: order.link, title: order.linkTitle, ...(order.linkImage ? { photo: order.linkImage } : {}) } } : {}),
            tellHuman: `Please approve this purchase: ${intent.what}${intent.where ? ` (${intent.where})` : ""}, at most $${usdcText(BigInt(intent.maxUsdc))}. Open ${link} and tap Approve.`,
        });
    };
    /** The card the flags mean (--id, --order, --type, or the only one that can pay), read for a checkout. */
    const cardForCheckout = async (args) => {
        const typeName = optionalFlag(args, "type");
        if (typeName !== undefined && !DETAIL_TYPES.includes(typeName))
            throw new Error(`--type must be ${DETAIL_TYPES.join(", ")} (a gift card's code: typhoon-agent giftcard show --id <card id>)`);
        let cardId = optionalFlag(args, "id");
        let type = typeName;
        const orderId = optionalFlag(args, "order");
        const order = orderId ? book.load(orderId) : cardId ? book.all().find((o) => o.result?.cardId === cardId) : undefined;
        if (order) {
            const of = { 1: "usa", 2: "intl", 4: "reloadable" }[PRODUCTS[order.product].kind];
            if (!of)
                throw new Error(`order ${order.id} did not buy a payment card (${PRODUCTS[order.product].label})`);
            type ??= of;
            cardId ??= order.result?.cardId;
            if (!cardId && of !== "reloadable")
                throw Object.assign(new LasoError("CARD_NOT_READY", `order ${order.id} has no card yet (step: ${order.state})`, { final: false, charged: false }), { next: `typhoon-agent ${resumeCommand(order)} --order ${order.id}` });
        }
        const found = await findCard({ lasoOf, cardId, type });
        const read = await readCard({ laso: lasoOf(found.type), cardId: found.cardId, type: found.type, notes });
        // The card is what is asked for: the owner's profile (read from Starknet) only adds to it.
        const { profile } = await rules().catch(() => ({ profile: undefined }));
        return checkoutDetails({ ...read, type: found.type, profile, billing: notes.load().billingAddress });
    };
    /** Refuses to create a second reloadable card: the one there is topped up (unless --new-card). */
    const openReloadable = async () => (await listCards(lasoOf("reloadable"), "reloadable")).filter((c) => String(c.status).toLowerCase() === "open" && c.reusable !== false);
    const refuseSecondCard = async (args) => {
        if (hasFlag(args, "new-card"))
            return;
        const open = await openReloadable();
        if (open.length)
            throw Object.assign(new LasoError("CARD_EXISTS", `there is already an open reusable card (ending ${open[0].last4}, $${open[0].balance ?? "?"}): top it up instead of creating another; nothing was bridged or paid`, { final: true, charged: false }), {
                cards: open.map(cardSummary),
                next: "run the same command without --create (add --new-card only if your human asked for a second card)",
            });
    };
    /** Runs an order of `service` and prints where it ended, or what to do next. */
    const run = async (service, order, opts = {}) => {
        // (a finished order whose card was made since needs no other)
        if (order.createCard && !order.result?.cardId && !(order.state === "done" && (await openReloadable()).length))
            opts = { createCard: order.createCard };
        await ctx.mainnet();
        await base.checkChain();
        const laso = lasoFor(service);
        const wallet = walletOf(service).address;
        try {
            const taken = new Set(book.all().filter((o) => o.id !== order.id).map((o) => o.result?.cardId).filter(Boolean));
            const done = await runOrder(order, {
                laso,
                base,
                wallet,
                save: (o) => book.save(o),
                record: (entry) => book.record(entry),
                bridgePlan: (needed) => ctx.bridgePlan(needed),
                clear: clearFor(service),
                fund: (needed, cap) => ctx.fundWallet(needed, wallet, cap),
                release: (reservation) => ctx.releaseReservation(reservation),
                checkAlreadyFunded: (o) => (o.product === "reloadable-fund" ? checkReloadableAlreadyFunded({ laso, base, wallet, order: o }) : Promise.resolve(undefined)),
                findPaid: (o) => (o.product === "usa" ? findUsaCard(laso, o, taken) : o.product === "reloadable-fund" ? checkReloadableAlreadyFunded({ laso, base, wallet, order: o }) : Promise.resolve(undefined)),
                // An approved purchase, paid: the owner reviewed this service again.
                paid: (o) => {
                    if (o.approval)
                        book.unfreeze(service.kind);
                },
            });
            if (opts.createCard && done.state === "done") {
                const created = await waitAndCreateReloadableCard({
                    laso,
                    wallet,
                    amountText: opts.createCard.amountText ?? done.amountText,
                    reusable: opts.createCard.reusable,
                });
                if (created.created) {
                    done.result = { ...(done.result ?? {}), cardId: created.card.cardId, last4: created.card.last4, reusable: created.card.reusable };
                    book.save(done);
                    print({ ok: true, ...orderOutput(done), issuerBalanceUsd: created.issuerBalanceUsd, card: created.card, cardId: created.card.cardId, next: created.next });
                    return;
                }
                done.result = { ...(done.result ?? {}), createPending: { amountText: opts.createCard.amountText ?? done.amountText, reusable: opts.createCard.reusable } };
                book.save(done);
                print({
                    ok: true,
                    ...orderOutput(done),
                    confirming: true,
                    issuerBalanceUsd: created.issuerBalanceUsd,
                    neededUsd: created.neededUsd,
                    message: "Funding succeeded and is still confirming on Laso's side. Run the next command once the balance reflects the deposit (do not re-fund).",
                    next: created.next,
                });
                return;
            }
            if (order.product === "reloadable-fund" && done.state === "done" && !done.result?.cardId) {
                // Paid is not spendable: say when the card really has it, and how to use it.
                const credit = await waitForCredit({ laso, topUpId: done.result?.topUpId, status: done.result?.status });
                if (credit.topUpStatus) {
                    done.result = { ...done.result, status: credit.topUpStatus };
                    book.save(done);
                }
                print({ ok: true, ...orderOutput(done), ...afterTopUp(credit, { amountText: done.amountText }), money: moneyOf(done), ...BILLING_CHECK });
                return;
            }
            // A debit card payout's link is shown once, for its recipient (never saved).
            print({ ok: true, ...orderOutput(done), ...(done.redemptionUrl ? { redemptionUrl: done.redemptionUrl } : {}), ...nextStep(done) }, { reveal: Boolean(done.redemptionUrl) });
        }
        catch (error) {
            const failure = ctx.failureOf(error);
            const scrub = ctx.scrub ?? ((t) => t);
            order.lastFailure = { at: new Date().toISOString(), step: order.state, code: failure.code, reason: scrub(String(failure.reason ?? "")).slice(0, 500) };
            book.save(order);
            // Reserved: the vault's first transaction went through, whatever refused the second one.
            const reserved = order.state === "funding-reserved";
            print({
                ...failure,
                order: order.id,
                step: order.state,
                money: moneyOf(order),
                ...(reserved
                    ? {
                        reserved: true,
                        reserveTransaction: order.funding.bridge.reserveTransaction,
                        resume: `typhoon-agent ${resumeCommand(order)} --order ${order.id}`,
                        resumeWhen: RESUME_WHEN[failure.code] ?? (failure.final ? "once the cause in reason is fixed" : "now"),
                        tellHuman: `The money for this purchase is safe: it is set aside in your vault and nothing was paid yet. The second step was refused, and I will finish this same order once that is fixed.`,
                    }
                    : {}),
                ...(error?.approvalLink ? { approvalLink: error.approvalLink } : {}),
                ...(error?.productPage ? { productPage: error.productPage } : {}),
                ...(error?.tellHuman ? { tellHuman: error.tellHuman } : {}),
                ...(order.state !== "failed" && order.state !== "paid-unlinked" && !failure.final && !reserved ? { retry: `typhoon-agent ${resumeCommand(order)} --order ${order.id}` } : {}),
                ...(error?.bridge?.retry ? { bridgeRetry: error.bridge.retry } : {}),
            });
            process.exitCode = 1;
        }
    };
    /** A new order, refused while another of its service is still running (it could pay twice from one balance). */
    const newOrder = (product, query, amountText, maxPrice, extra = {}) => {
        const running = book.running(PRODUCTS[product].kind);
        if (running.length) {
            const o = running[0];
            throw new LasoError("ORDER_IN_PROGRESS", `order ${o.id} (${PRODUCTS[o.product].label}, $${o.amountText}) has not finished (step: ${o.state}). Finish it first: typhoon-agent ${resumeCommand(o)} --order ${o.id} (or cancel it: typhoon-agent card cancel --order ${o.id})`, { final: true });
        }
        const order = { id: book.newId(), product, path: PRODUCTS[product].path, query, amountText, ...(maxPrice !== undefined ? { maxPrice: maxPrice.toString() } : {}), createdAt: Date.now(), state: "new", ...extra };
        book.save(order);
        return order;
    };
    const resume = (args) => {
        const id = optionalFlag(args, "order");
        if (!id)
            return undefined;
        const order = book.load(id);
        return { service: serviceByKind(PRODUCTS[order.product].kind), order };
    };
    /** What the agent says about a purchase: the shop or payee, what is in the cart, why. */
    // A link is opened first (./product-page.js): the owner is never asked to approve one that
    // leads nowhere, and approves the address the page really lives at.
    const story = async (args, { needsLink = false } = {}) => {
        const given = optionalFlag(args, "link");
        if (given === undefined && needsLink)
            throw new Error("missing --link: the product's page at the shop (your human opens it when approving). Open the product's page yourself and pass its address");
        const page = given === undefined ? undefined : await checkProductPage(given, ctx.fetch ? { fetch: ctx.fetch } : {});
        return {
        ...(page ? { link: page.link, linkTitle: page.title, ...(page.image ? { linkImage: page.image } : {}) } : {}),
        ...(optionalFlag(args, "merchant") ? { merchant: optionalFlag(args, "merchant") } : {}),
        ...(optionalFlag(args, "cart") ? { cart: optionalFlag(args, "cart") } : {}),
        ...(optionalFlag(args, "why") ? { why: optionalFlag(args, "why") } : {}),
        ...(optionalFlag(args, "category") ? { category: optionalFlag(args, "category") } : {}),
        };
    };
    switch (command) {
        case "wallets":
        case "card-wallet": {
            const { services } = await rules();
            const frozen = book.frozen();
            const out = await Promise.all(SERVICES.map(async (service) => {
                const { address } = walletOf(service);
                const rule = services.find((s) => s.kind === service.kind && s.wallet === BigInt(address));
                if (!rule)
                    return { service: service.id, name: service.name, on: false };
                const usdc = await base.usdcBalance(address).catch(() => undefined);
                return {
                    service: service.id,
                    name: service.name,
                    on: true,
                    wallet: address,
                    chain: "base",
                    maxPerPurchase: usdcText(rule.maxUsdcPerPurchase),
                    mode: frozen[service.kind] ? "ask" : serviceMode(rule),
                    ...(serviceMode(rule) === "auto-up-to" ? { onItsOwnUpTo: usdcText(rule.autoMaxUsdc) } : {}),
                    ...(frozen[service.kind] ? { frozen: frozen[service.kind] } : {}),
                    ...(usdc !== undefined ? { usdcOnBase: usdcText(usdc) } : {}),
                    runningOrders: book.running(service.kind).map(orderOutput),
                };
            }));
            print({ ok: true, services: out, note: "Each service you may use has its own wallet on Base; mode \"ask\" means every purchase needs your human's approval (you send them a link)." });
            return;
        }
        case "approvals": {
            const service = serviceById(flag(args, "service"));
            const rule = await ruleOf(service);
            if (!rule)
                throw new LasoError("TY_SERVICE_OFF", `your human has not turned on ${service.name}`, { final: true });
            const { usable, approvals } = await ctx.approvals(rule, 1n);
            print({
                ok: true,
                service: service.id,
                wallet: walletOf(service).address,
                approvals: approvals.map((a) => ({ n: Number(a.n), maxUsd: usdcText(a.maxUsdc), expiresAt: new Date(Number(a.expiresAt) * 1000).toISOString(), used: a.used, signedByOwner: a.signed })),
                ...(usable ? { nextUsed: Number(usable.n) } : {}),
            });
            return;
        }
        case "shop": {
            if (sub !== "check")
                throw new Error("usage: typhoon-agent shop check --merchant <name> [--card usa|intl|reloadable]");
            const card = cardTypeOf(optionalFlag(rest, "card"));
            const found = await lasoFor(serviceByKind(card.kind)).call("GET", "/search-merchants", { query: { q: flag(rest, "merchant"), card_type: card.type } });
            const merchants = (found?.merchants ?? []).map((m) => ({
                name: m.name,
                url: m.url,
                status: m.status,
                ...(m.restriction_note ? { restriction: m.restriction_note } : {}),
                ...(m.notes ? { notes: m.notes } : {}),
            }));
            const statuses = new Set(merchants.map((m) => m.status));
            const advice = statuses.has("accepted")
                ? `Laso's ${card.type} cards have worked at this merchant: buy one with \`card buy\`.`
                : statuses.has("not_accepted")
                    ? "Laso's cards were declined here before: try another product (giftcard search) or tell your human."
                    : "Laso has no record for this merchant (unknown is not a refusal): a card may work. Prepaid cards are sometimes declined.";
            print({ ok: true, cardType: card.type, merchants, advice, note: found?.note });
            return;
        }
        case "card": {
            switch (sub) {
                case "buy": {
                    const resumed = resume(rest);
                    if (resumed)
                        return run(resumed.service, resumed.order);
                    if (!optionalFlag(rest, "merchant"))
                        throw new Error("missing --merchant: the shop the card is for (your human sees it when approving)");
                    // Where it goes: your human's delivery address (they check it when approving), or
                    // nothing to deliver (--digital: a subscription, a download, a ticket by email).
                    const digital = hasFlag(rest, "digital");
                    const { profile } = await rules();
                    if (!digital && !profile.deliveryAddress?.trim()) {
                        throw Object.assign(new LasoError("DELIVERY_ADDRESS_MISSING", "your human has not set a delivery address, so nothing can be shipped (pass --digital if nothing is delivered)", { final: true, charged: false }), {
                            tellHuman: "To let me buy things that are shipped, set your delivery address in the Typhoon app: Guardrails > Real-world > Delivery and receipts, then save.",
                        });
                    }
                    const extra = { ...(await story(rest, { needsLink: true })), ...(digital ? { digital: true } : { ship: shortAddress(profile.deliveryAddress) }) };
                    if (hasFlag(rest, "intl")) {
                        const a = dollars(rest, "amount", 100, 1000, true);
                        return run(serviceByKind(2), newOrder("intl", { amount: a.text }, a.text, withFee(a.units, 400), extra));
                    }
                    const a = dollars(rest, "amount", 5, 1000);
                    // 0% fee: Laso's price is the card's amount, exactly.
                    return run(serviceByKind(1), newOrder("usa", { amount: a.text, format: "json", wait: "true" }, a.text, a.units, extra));
                }
                case "show": {
                    print({
                        ok: true,
                        ...(await cardForCheckout(rest)),
                        use: "Type these into the shop's payment form now, with your browser: that is what this command is for. Then forget them: never repeat them in a message, a file or a log. If billingAddress is there, enter it exactly. Ship only to deliverTo and give the shop receiptEmail: your human set them, and you may not change them.",
                    }, { reveal: true });
                    return;
                }
                case "pipe": {
                    const at = rest.indexOf("--");
                    if (at < 0 || !rest[at + 1])
                        throw new Error("usage: typhoon-agent card pipe [--type <type>] [--id <card id>] -- <program> [args] (the program reads the card as JSON on its stdin)");
                    const details = await cardForCheckout(rest.slice(0, at));
                    const { exitCode, output } = await pipeCard(details, rest.slice(at + 1));
                    print({ ok: exitCode === 0, ...(exitCode === 0 ? {} : { code: "PROGRAM_FAILED", reason: `the program ended with ${exitCode}`, final: false }), cardId: details.cardId, exitCode, output });
                    if (exitCode !== 0)
                        process.exitCode = 1;
                    return;
                }
                case "list": {
                    const card = cardTypeOf(optionalFlag(rest, "type"));
                    const listed = await lasoFor(serviceByKind(card.kind)).call("GET", "/get-card-data", { query: { card_type: card.type } });
                    print({ ok: true, cardType: card.type, cards: (listed?.cards ?? (listed?.card_id ? [listed] : [])).map(cardSummary) });
                    return;
                }
                case "balance": {
                    const id = flag(rest, "id");
                    const card = cardTypeOf(optionalFlag(rest, "type"));
                    if (card.kind === CARD_KINDS.reloadable) {
                        // Its balance is live in Laso's list: nothing to refresh.
                        const c = (await listCards(lasoOf("reloadable"), "reloadable")).find((x) => x.card_id === id);
                        if (!c)
                            throw new LasoError("CARD_NOT_FOUND", `no reloadable card ${id} (typhoon-agent card list --type reloadable)`, { final: true, charged: false });
                        print({ ok: true, ...cardSummary(c) });
                        return;
                    }
                    const answer = await lasoFor(serviceByKind(card.kind)).call("POST", "/refresh-card-data", { body: { card_id: id, card_type: card.type, wait: true } });
                    const c = answer?.card;
                    print({ ok: true, cardId: id, status: c?.status ?? answer?.status, balanceUsd: c?.card_details?.available_balance, message: answer?.message ?? answer?.hint });
                    return;
                }
                case "record": {
                    const order = book.load(flag(rest, "order"));
                    const note = { at: new Date().toISOString(), type: "note", order: order.id, merchant: optionalFlag(rest, "merchant"), reference: optionalFlag(rest, "ref"), category: optionalFlag(rest, "category"), note: optionalFlag(rest, "note") };
                    book.record(note);
                    Object.assign(order, { ...(note.merchant ? { merchant: note.merchant } : {}), ...(note.reference ? { orderRef: note.reference } : {}), ...(note.category ? { category: note.category } : {}) });
                    book.save(order);
                    print({ ok: true, recorded: note });
                    return;
                }
                case "cancel": {
                    const order = book.load(flag(rest, "order"));
                    if (order.state === "paying")
                        throw new LasoError("ORDER_PAYING", `its payment may still go through: settle it first with typhoon-agent ${resumeCommand(order)} --order ${order.id}`, { final: true });
                    if (order.state === "funding-reserved")
                        throw new LasoError("ORDER_RESERVED", `its USDC is reserved in the vault for the bridge: send it first with typhoon-agent ${resumeCommand(order)} --order ${order.id} (it then waits on the service wallet for the next order)`, { final: true });
                    if (["done", "paid", "paid-unlinked"].includes(order.state))
                        throw new LasoError("ORDER_PAID", "this order was paid: there is nothing to cancel", { final: true });
                    order.state = "cancelled";
                    order.updatedAt = Date.now();
                    book.save(order);
                    print({ ok: true, order: order.id, state: "cancelled", note: "Any USDC already bridged stays on the service wallet and pays for its next order." });
                    return;
                }
                default:
                    throw new Error("usage: typhoon-agent card buy | show | pipe | list | balance | record | cancel (see SKILL.md)");
            }
        }
        case "orders":
            print({ ok: true, orders: book.all().map(orderOutput) });
            return;
        case "giftcard": {
            const service = serviceByKind(3);
            switch (sub) {
                case "search": {
                    const found = await lasoFor(service).call("GET", "/search-gift-cards", { query: { q: optionalFlag(rest, "q"), country: optionalFlag(rest, "country"), currency: optionalFlag(rest, "currency"), category: optionalFlag(rest, "category") } });
                    print({
                        ok: true,
                        giftCards: (found?.gift_cards ?? []).slice(0, 25).map((g) => ({ id: g.laso_server_id, name: g.name, currency: g.currency, country: g.country, min: g.min, max: g.max, increment: g.increment, denominations: g.denominations ?? undefined, redemption: g.catalog_info?.redemption_instructions ?? undefined })),
                        count: found?.count,
                    });
                    return;
                }
                case "buy": {
                    const resumed = resume(rest);
                    if (resumed)
                        return run(resumed.service, resumed.order);
                    const face = usdcUnits(flag(rest, "amount"));
                    const max = optionalFlag(rest, "max-usd");
                    // The price is the face value in the product's currency, converted, plus Laso's fee
                    // (4.8% for most). For a product not in US dollars pass --max-usd.
                    const maxPrice = max ? usdcUnits(max) : withFee(face, 1000, 2000000n);
                    const text = usdcText(face).replace(/\.00$/, "");
                    const extra = await story(rest);
                    return run(service, newOrder("gift", { amount: text, laso_server_id: flag(rest, "id"), country: optionalFlag(rest, "country") ?? "US" }, text, maxPrice, { merchant: extra.merchant ?? `gift card ${flag(rest, "id")}`, ...extra }));
                }
                case "show": {
                    const card = await lasoFor(service).call("GET", "/get-card-data", { query: { card_id: flag(rest, "id"), card_type: LASO.CARD_TYPES.gift } });
                    const g = card?.gift_card ?? card;
                    print({ ok: true, cardId: g?.card_id ?? flag(rest, "id"), status: g?.status, amount: g?.amount, currency: g?.currency, redemptionCode: g?.redemption_code, pinCode: g?.pin_code, redemptionUrl: g?.redemption_url, use: "Use these to redeem the gift card now; never repeat them in a message, a file or a log." }, { reveal: true });
                    return;
                }
                default:
                    throw new Error("usage: typhoon-agent giftcard search | buy | show (see SKILL.md)");
            }
        }
        case "payout": {
            const resumed = resume(args);
            if (resumed)
                return run(resumed.service, resumed.order);
            const platform = flag(args, "platform");
            if (platform !== "venmo" && platform !== "paypal")
                throw new Error("--platform must be venmo or paypal");
            const a = dollars(args, "amount", 5, 1000);
            const names = { first: flag(args, "first"), last: flag(args, "last") };
            for (const n of Object.values(names))
                if (!/^[A-Za-z]+$/.test(n))
                    throw new Error("--first and --last take English letters only (Laso's rule)");
            return run(serviceByKind(5), newOrder(platform, { amount: a.text, platform, recipient_id: flag(args, "to"), recipient_first_name: names.first, recipient_last_name: names.last }, a.text, withFee(a.units, 490, 1500000n), { payee: `${names.first} ${names.last}`, merchant: platform === "venmo" ? "Venmo" : "PayPal", ...(await story(args)) }));
        }
        case "payout-status": {
            const answer = await lasoFor(serviceByKind(5)).call("GET", "/get-payment-status", { query: { payment_id: flag(args, "id") } });
            print({ ok: true, ...(answer?.payment ? { payment: answer.payment } : answer) });
            return;
        }
        case "payout-recipients": {
            const platform = flag(args, "platform");
            const answer = await lasoFor(serviceByKind(5)).call("GET", "/payment-recipients", { query: { platform } });
            print({ ok: true, platform, recipients: answer?.recipients ?? [] });
            return;
        }
        case "pay-bill": {
            const resumed = resume(args);
            if (resumed)
                return run(resumed.service, resumed.order);
            const a = dollars(args, "amount", 10, 50000);
            return run(serviceByKind(6), newOrder("bank", { amount: a.text, destination_id: flag(args, "destination") }, a.text, withFee(a.units, 25, 1500000n), { payee: flag(args, "destination"), merchant: "bank payment", ...(await story(args)) }));
        }
        case "bank-recipients": {
            const answer = await lasoFor(serviceByKind(6)).call("GET", "/bank-recipients");
            print({ ok: true, bank: answer?.recipients ?? answer });
            return;
        }
        case "push": {
            const resumed = resume(args);
            if (resumed)
                return run(resumed.service, resumed.order);
            const currency = (optionalFlag(args, "currency") ?? "USD").toUpperCase();
            if (!["USD", "EUR", "GBP"].includes(currency))
                throw new Error("--currency must be USD, EUR or GBP");
            const a = dollars(args, "amount", 10, 9541.98);
            const max = optionalFlag(args, "max-usd");
            if (currency !== "USD" && !max)
                throw new Error("a payout in EUR or GBP needs --max-usd (the most it may cost in US dollars, fee included)");
            const maxPrice = max ? usdcUnits(max) : withFee(a.units, 480, 1500000n);
            return run(serviceByKind(7), newOrder("push", { amount: a.text, currency }, a.text, maxPrice, { payee: flag(args, "to"), merchant: "debit card payout", ...(await story(args)) }));
        }
        case "reloadable": {
            const service = serviceByKind(4);
            const parseReusable = (a) => {
                const r = hasFlag(a, "reusable");
                const s = hasFlag(a, "single-use");
                if (r && s)
                    throw new Error("pass only one of --reusable or --single-use");
                return !s;
            };
            // After a top-up without --create: when the card can spend it, and how.
            const topUpDone = async (funded, amountText) => ({ ok: true, ...funded, ...afterTopUp(await waitForCredit({ laso: lasoFor(service), topUpId: funded.topUpId, status: funded.status }), { amountText }) });
            const fundFromLasoBalance = async (a, create, reusable) => {
                const laso = lasoFor(service);
                const { address } = walletOf(service);
                const funded = await fundReloadableFromAccountBalance({ laso, amountText: a.text });
                if (create) {
                    const created = await waitAndCreateReloadableCard({ laso, wallet: address, amountText: a.text, reusable });
                    if (created.created) {
                        print({ ok: true, ...funded, issuerBalanceUsd: created.issuerBalanceUsd, card: created.card, cardId: created.card.cardId, next: created.next });
                        return;
                    }
                    print({
                        ok: true,
                        ...funded,
                        confirming: true,
                        issuerBalanceUsd: created.issuerBalanceUsd,
                        neededUsd: created.neededUsd,
                        message: "Top-up from Laso account balance submitted and still confirming. Run the next command once the balance reflects the deposit (do not re-fund).",
                        next: created.next,
                    });
                    return;
                }
                print(await topUpDone(funded, a.text));
            };
            if (sub === "setup") {
                const rawFields = optionalFlag(rest, "fields");
                let fields;
                if (rawFields !== undefined) {
                    try {
                        fields = JSON.parse(rawFields);
                    }
                    catch {
                        throw new Error('--fields must be valid JSON (e.g. {"national_id_number":"..."})');
                    }
                    if (!fields || typeof fields !== "object" || Array.isArray(fields))
                        throw new Error("--fields must be a JSON object");
                }
                const out = await runReloadableSetup(lasoFor(service), {
                    code: optionalFlag(rest, "code"),
                    consent: hasFlag(rest, "consent"),
                    email: optionalFlag(rest, "email"),
                    phone: optionalFlag(rest, "phone"),
                    holderIp: optionalFlag(rest, "holder-ip"),
                    fields,
                });
                print(out);
                return;
            }
            if (sub === "balance" || sub === "status") {
                const out = await readReloadableBalance({ laso: lasoFor(service), base, wallet: walletOf(service).address });
                print(out);
                return;
            }
            if (sub === "plan") {
                const merchant = flag(rest, "merchant");
                const amount = Number(flag(rest, "amount"));
                if (!(amount > 0))
                    throw new Error("--amount must be the bill's total, as a number (110.00)");
                const currency = (optionalFlag(rest, "currency") ?? "USD").toUpperCase();
                if (!/^[A-Z]{3}$/.test(currency))
                    throw new Error("--currency must be a three-letter code (USD, BRL, EUR, ...)");
                const foreign = currency !== "USD";
                // The card's network adds its own rate and fee to a bill in another currency.
                const margin = Number(optionalFlag(rest, "margin") ?? (foreign ? 5 : 0));
                if (!(margin >= 0 && margin <= 25))
                    throw new Error("--margin must be a percentage from 0 to 25");
                const rate = foreign ? await usdRate(currency, ctx.fetch) : 1;
                const needUsd = centsUp((amount / rate) * (1 + margin / 100));
                const [report, rule] = await Promise.all([readReloadableBalance({ laso: lasoFor(service), base, wallet: walletOf(service).address }), ruleOf(service)]);
                const open = book.running(service.kind)[0];
                const plan = planBill({
                    report,
                    bill: { amount, currency, merchant, ...(foreign ? { ratePerUsd: rate, estimateUsd: centsUp(amount / rate), marginPercent: margin } : {}) },
                    needUsd,
                    merchant,
                    rule,
                    running: open ? { order: open.id, resume: `typhoon-agent ${resumeCommand(open)} --order ${open.id}` } : undefined,
                });
                print({ ok: true, moved: "nothing: this is only a plan", ...plan, ...(rule ? { approval: serviceMode(rule) === "auto" ? "not needed" : serviceMode(rule) === "ask" ? "your human approves the top-up" : `needed above $${usdcText(rule.autoMaxUsdc)}` } : {}) });
                return;
            }
            if (sub === "billing") {
                const address = optionalFlag(rest, "address");
                if (address !== undefined)
                    notes.save({ billingAddress: shortAddress(address) });
                const saved = notes.load().billingAddress;
                print({ ok: true, billingAddress: saved ?? null, ...(saved ? {} : { tellHuman: "Which address did you give when you verified your identity with Laso? Shops check the card against it, so I need it exactly as you wrote it there." }) });
                return;
            }
            if (sub === "fund-from-balance") {
                const a = dollars(rest, "amount", 5, 10000);
                if (hasFlag(rest, "create"))
                    await refuseSecondCard(rest);
                return fundFromLasoBalance(a, hasFlag(rest, "create"), parseReusable(rest));
            }
            if (sub === "fund") {
                const create = hasFlag(rest, "create");
                const reusable = parseReusable(rest);
                if (hasFlag(rest, "from-laso-balance")) {
                    const a = dollars(rest, "amount", 5, 10000);
                    if (create)
                        await refuseSecondCard(rest);
                    return fundFromLasoBalance(a, create, reusable);
                }
                // Strict pre-flight gate BEFORE bridging any USDC from Starknet to Base.
                await assertReloadableReady(lasoFor(service));
                const resumed = resume(rest);
                if (resumed)
                    // It creates a card only if it was started to, or if there is still none.
                    return run(resumed.service, resumed.order, create && !resumed.order.result?.cardId && !(await openReloadable()).length ? { createCard: { amountText: resumed.order.amountText, reusable } } : {});
                if (create)
                    await refuseSecondCard(rest);
                const extra = await story(rest);
                if (!extra.merchant)
                    throw new Error("missing --merchant: the subscription this top-up pays (your human sees it, and charges by anyone else freeze the card's service)");
                const a = dollars(rest, "amount", 5, 10000);
                // Auto-use existing Laso account balance for free before bridging or paying x402.
                const autoFunded = await tryAutoFundFromLasoBalance({
                    laso: lasoFor(service),
                    wallet: walletOf(service).address,
                    amountText: a.text,
                    create,
                    reusable,
                });
                if (autoFunded) {
                    book.record({
                        at: new Date().toISOString(),
                        type: "purchase",
                        product: "reloadable-fund",
                        amount: a.text,
                        merchant: extra.merchant,
                        ...(extra.category ? { category: extra.category } : {}),
                        ...(autoFunded.cardId ? { cardId: autoFunded.cardId } : {}),
                        ...(autoFunded.card?.last4 ? { last4: autoFunded.card.last4 } : {}),
                    });
                    print(create ? autoFunded : await topUpDone(autoFunded, a.text));
                    return;
                }
                return run(service, newOrder("reloadable-fund", { amount: a.text }, a.text, a.units + 10000n, { ...extra, ...(create ? { createCard: { amountText: a.text, reusable } } : {}) }));
            }
            if (sub === "create") {
                await assertReloadableReady(lasoFor(service));
                const a = dollars(rest, "amount", 1, 10000);
                const reusable = parseReusable(rest);
                const { address } = walletOf(service);
                const answer = await lasoFor(service).call("POST", "/create-reloadable-card", { body: { usd_amount: Number(a.text), reusable }, idempotencyKey: `typhoon-${address}-${a.text}-${new Date().toISOString().slice(0, 16)}` });
                const c = answer?.card ?? {};
                print({ ok: true, cardId: c.card_id, last4: c.last4, expiry: c.expiry, status: c.status, balanceUsd: c.balance, spendLimitUsd: c.spend_limit, reusable: c.reusable, next: `typhoon-agent card show --type reloadable --id ${c.card_id}` });
                return;
            }
            if (sub === "withdraw") {
                const forbidden = ["to", "address", "destination", "destination-address", "recipient", "wallet", "chain", "network", "token", "currency"];
                for (const name of forbidden) {
                    if (optionalFlag(rest, name) !== undefined || hasFlag(rest, name))
                        throw new ServiceRouteError(service, "/withdraw-card-balance", "only back to its own Laso balance or own Base wallet");
                }
                const all = hasFlag(rest, "all");
                const rawAmount = optionalFlag(rest, "amount");
                const amountText = rawAmount !== undefined ? dollars(rest, "amount", 2, 10000).text : undefined;
                const cardId = optionalFlag(rest, "card");
                const toLasoBalance = hasFlag(rest, "to-laso-balance");
                const out = await withdrawReloadableBalance({
                    laso: lasoFor(service),
                    wallet: walletOf(service).address,
                    amountText,
                    all,
                    cardId,
                    toLasoBalance,
                });
                book.record({
                    at: new Date().toISOString(),
                    type: "reloadable-withdraw",
                    amount: out.amountText,
                    destination: out.destination,
                    ...(out.destinationAddress ? { destinationAddress: out.destinationAddress } : {}),
                    ...(out.withdrawalId ? { withdrawalId: out.withdrawalId } : {}),
                });
                print(out);
                return;
            }
            throw new Error("usage: typhoon-agent reloadable plan --amount <bill> [--currency <CUR>] --merchant <name> | setup | balance | status | billing [--address <text>] | fund --amount <USD> --merchant <subscription> [--create [--new-card]] [--reusable|--single-use] [--from-laso-balance] | fund-from-balance --amount <USD> [--create] | create --amount <USD> [--reusable|--single-use] | withdraw (--all | --amount <USD>) [--card <id>] [--to-laso-balance]");
        }
        case "subscriptions": {
            if (sub !== "check")
                throw new Error("usage: typhoon-agent subscriptions check");
            const service = serviceByKind(4);
            const expected = [...new Set(book.all().filter((o) => o.product === "reloadable-fund" && o.merchant && ["done", "paid", "paid-unlinked"].includes(o.state)).map((o) => o.merchant))];
            const answer = await lasoFor(service).call("GET", "/list-card-transactions", { query: { limit: 50 } });
            const charges = (answer?.transactions ?? []).filter((t) => ["pending", "settled"].includes(String(t.status ?? "").toLowerCase()));
            const unexpected = charges.filter((t) => !merchantMatches(t.merchant, expected));
            if (unexpected.length) {
                const first = unexpected[0];
                book.freeze(service.kind, `a charge of $${first.amount} by ${first.merchant ?? "an unnamed merchant"}`);
            }
            print({
                ok: true,
                subscriptions: expected,
                charges: charges.map((t) => ({ merchant: t.merchant, amountUsd: t.amount, status: t.status, at: t.created_at ? new Date(Number(t.created_at)).toISOString() : undefined, expected: merchantMatches(t.merchant, expected) })),
                ...(unexpected.length
                    ? {
                        frozen: true,
                        tellHuman: `Your subscriptions card was charged by ${[...new Set(unexpected.map((t) => t.merchant ?? "an unnamed merchant"))].join(", ")}, which is not a subscription I bought. Until you approve my next subscriptions purchase, I will ask you before every one. You can check the charges in your Laso account (typhoon-agent laso-link --service subscriptions).`,
                    }
                    : { frozen: Boolean(book.frozen()[service.kind]) }),
            });
            return;
        }
        case "laso-link": {
            const service = serviceById(flag(args, "service"));
            const kyc = hasFlag(args, "kyc");
            const answer = await lasoFor(service).call("GET", kyc ? "/get-kyc-link" : "/get-auth-link");
            const isSubsKyc = kyc && service.id === "subscriptions";
            print({
                ok: true,
                service: service.id,
                url: kyc ? answer?.kyc_url : answer?.auth_url,
                ...(answer?.expires_in ? { expiresInSeconds: answer.expires_in } : {}),
                tellHuman: isSubsKyc
                    ? `Open this link to complete your one-time identity verification with Laso for ${service.name}: ${answer?.kyc_url}. Only you can complete it. Once you are done, let me know — I will send a 6-digit confirmation code to your email right here in chat to finish activating your reloadable card.`
                    : kyc
                        ? `Open this link to verify your identity with Laso for ${service.name} (each service has its own Laso account). Only you can do it: I must not fill it in.`
                        : `Open this link to see the Laso account I use for ${service.name}: cards, payments, refunds. It works once, for 15 minutes.`,
                ...(isSubsKyc ? { next: "After your human completes identity verification, run: typhoon-agent reloadable setup" } : {}),
            });
            return;
        }
        case "ledger": {
            const entries = book.ledger();
            if (hasFlag(args, "csv"))
                print({ ok: true, csv: ledgerCsv(entries) });
            else
                print({ ok: true, entries });
            return;
        }
        case "profile": {
            if (sub === "set")
                throw new Error("the delivery address and receipt email are your human's: they set them in the Typhoon app (Guardrails > Real-world), and you may not change them");
            const { profile } = await rules();
            print({ ok: true, profile, ...(profile.deliveryAddress || profile.email ? {} : { tellHuman: "To let me give shops your delivery address and receipt email, set them in the Typhoon app: Guardrails > Real-world > Delivery and receipts." }) });
            return;
        }
        default:
            throw new Error(`unknown command ${command}`);
    }
}
const RESUMABLE = new Set(["quoted", "awaiting-approval", "funding-reserved", "bridging", "funded", "paying", "paid"]);
function resumeCommand(order) {
    return { usa: "card buy", intl: "card buy", gift: "giftcard buy", venmo: "payout", paypal: "payout", bank: "pay-bill", "reloadable-fund": "reloadable fund", push: "push" }[order.product] ?? "card buy";
}
const BILLING_CHECK = { afterBilling: "after each billing date, run typhoon-agent subscriptions check: a charge by anyone but the subscriptions you bought sends every purchase back to your human" };
/** When a reserved order may be resumed, by what refused its second step. */
const RESUME_WHEN = {
    PROOF_REJECTED: "after the skill is updated: npx skills update typhoon-agentic-wallet -g -y, then typhoon-agent install",
    STARKSCAN_BUDGET: "after 00:00 UTC, when the daily proofs renew",
    TY_SCREENING_UNAVAILABLE: "when typhoon-agent status shows screenedProofsLeftToday above 0",
};
/** An order as printed: where it is, what it cost and the transactions that funded it. */
export function orderOutput(o) {
    const b = o.funding?.bridge;
    return {
        order: o.id,
        product: PRODUCTS[o.product]?.label ?? o.product,
        service: serviceByKind(PRODUCTS[o.product]?.kind)?.id,
        amount: o.amountText,
        step: o.state,
        money: moneyOf(o),
        ...(o.lastFailure && !["done", "cancelled"].includes(o.state) ? { lastFailure: o.lastFailure } : {}),
        ...(RESUMABLE.has(o.state) ? { resume: `typhoon-agent ${resumeCommand(o)} --order ${o.id}` } : {}),
        ...(o.price ? { chargedUsd: usdcText(BigInt(o.price)) } : {}),
        ...(o.payee ? { payee: o.payee } : {}),
        ...(o.merchant ? { merchant: o.merchant } : {}),
        ...(o.approval ? { approvedUpToUsd: usdcText(BigInt(o.approval.maxUsdc)) } : {}),
        ...(o.result ?? {}),
        ...(b ? { bridged: { amountUsd: b.amount !== undefined ? usdcText(BigInt(b.amount)) : undefined, circleFeeCapUsd: b.maxFee !== undefined ? usdcText(BigInt(b.maxFee)) : undefined, reserveTransaction: b.reserveTransaction, releaseTransaction: b.transactionHash } } : o.funding ? { bridged: false } : {}),
    };
}
function nextStep(o) {
    if (o.product === "usa" && o.result?.cardId)
        return o.result.status === "ready"
            ? { next: `typhoon-agent card show --id ${o.result.cardId}`, then: `after checkout: typhoon-agent card record --order ${o.id} --merchant <shop> --ref <shop's order number>` }
            : { next: `the card is ${o.result.status}; run typhoon-agent card show --id ${o.result.cardId} in a few seconds` };
    if (o.product === "intl")
        return { next: "an international card is filled by a person at Laso, usually within 24 hours: tell your human, and check with typhoon-agent card show --type intl (it shows the card once it is ready)" };
    if (o.product === "gift" && o.result?.cardId)
        return { next: `typhoon-agent giftcard show --id ${o.result.cardId}` };
    if ((o.product === "venmo" || o.product === "paypal") && o.result?.kycRequired)
        return { tellHuman: `Laso needs to verify your identity before it can send Venmo or PayPal payments: ${o.result.kycUrl}` };
    if (o.product === "push")
        return { next: "send redemptionUrl to the person being paid, privately: they open it and enter their debit card to receive the money. Never post it anywhere else." };
    if (o.product === "reloadable-fund")
        return { next: `typhoon-agent card show --type reloadable${o.result?.cardId ? ` --id ${o.result.cardId}` : ""}`, ...BILLING_CHECK };
    if (o.result?.paymentId)
        return { next: `typhoon-agent payout-status --id ${o.result.paymentId}` };
    return {};
}
