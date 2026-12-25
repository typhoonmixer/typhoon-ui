// A Laso card's details for a checkout, and what paying a bill with the reloadable card takes.
// Every answer says exactly what to do next: an agent never has to guess where a card's number is,
// which card to use, how much to add, or whether money that was added is ready to spend.
//
//   card show   (no id needed)  the card's number, expiry and CVV, from Laso's /get-card-data
//   card pipe -- <program>      the same details to a program's stdin, never printed
//   reloadable plan             which card pays a bill, what is missing, and the one next command
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LASO, LasoError } from "./laso.js";
import { luhn, redactCardNumbers } from "./redact.js";

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const lower = (v) => String(v ?? "").toLowerCase();
const dollarsOf = (v) => (v === undefined || v === null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
/** Dollars up to the next cent. */
export const centsUp = (n) => Math.ceil(n * 100 - 1e-6) / 100;

/** Small private files the card commands keep: approvals the issuer asked for, the billing address. */
export class CardNotes {
    constructor(dir) {
        this.dir = dir;
        this.path = join(dir, "card-notes.json");
    }
    load() {
        try {
            return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf8")) : {};
        }
        catch {
            return {};
        }
    }
    save(patch) {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        writeFileSync(this.path, JSON.stringify({ ...this.load(), ...patch }, null, 2), { mode: 0o600 });
        chmodSync(this.path, 0o600);
    }
    approval(cardId) {
        return this.load().approvals?.[cardId];
    }
    setApproval(cardId, id) {
        const approvals = { ...(this.load().approvals ?? {}) };
        if (id)
            approvals[cardId] = id;
        else
            delete approvals[cardId];
        this.save({ approvals });
    }
}

const balanceOf = (c) => dollarsOf(c.balance ?? c.card_details?.available_balance);
/** Whether a card can pay now: open (reloadable) or ready (one-time), and not known to be empty. */
const usable = (c) => ["open", "ready", "complete"].includes(lower(c.status)) && balanceOf(c) !== 0;
const shown = (type, c) => ({
    cardId: c.card_id,
    type,
    last4: c.last4 ?? (c.card_details?.card_number ? String(c.card_details.card_number).slice(-4) : undefined),
    status: c.status,
    balanceUsd: balanceOf(c),
    ...(type === "reloadable" ? { reusable: c.reusable } : {}),
});
/** A service wallet's cards of one type, as Laso lists them. */
export async function listCards(laso, type) {
    const listed = await laso.call("GET", "/get-card-data", { query: { card_type: LASO.CARD_TYPES[type] } });
    if (Array.isArray(listed?.cards))
        return listed.cards;
    if (listed?.card_id)
        return [listed];
    throw new LasoError("BALANCE_UNKNOWN", `Laso did not list the ${type} cards`, { final: false, charged: false });
}

/** The card types a card's details are read for, the one an agent keeps first. */
export const DETAIL_TYPES = ["reloadable", "usa", "intl"];

/**
 * The card a `card show` means: `cardId` (its type looked up when not given), or, without one, the
 * only card that can pay. More than one: the caller must choose, from the list the error carries.
 * `lasoOf(type)`: the Laso account that holds that type of card.
 */
export async function findCard({ lasoOf, cardId, type }) {
    if (cardId && type)
        return { cardId, type };
    const types = type ? [type] : DETAIL_TYPES;
    const found = [];
    const unread = [];
    for (const t of types) {
        try {
            for (const c of await listCards(lasoOf(t), t))
                found.push({ type: t, card: c });
        }
        catch (error) {
            unread.push({ type: t, reason: error.message, error });
        }
    }
    if (cardId) {
        const hit = found.find(({ card }) => card.card_id === cardId || card.queued_order_card_id === cardId);
        if (hit)
            return { cardId, type: hit.type };
    }
    const ready = found.filter(({ card }) => usable(card));
    if (!cardId && ready.length === 1)
        return { cardId: ready[0].card.card_id, type: ready[0].type };
    // A refusal that stands (a frozen account, a refused sign-in) is said as it is.
    if (!ready.length && unread.some((u) => u.error.final))
        throw unread.find((u) => u.error.final).error;
    if (unread.length && (cardId || !ready.length))
        throw Object.assign(new LasoError("BALANCE_UNKNOWN", `Laso did not answer for these cards: ${unread.map((u) => `${u.type} (${u.reason})`).join("; ")}. This does not mean there is no card: do not buy or fund one`, { final: false, charged: false }), {
            next: "run the same command again in a minute",
        });
    if (cardId)
        throw Object.assign(new LasoError("CARD_NOT_FOUND", `no card ${cardId} on your Laso accounts`, { final: true, charged: false }), {
            cards: found.map(({ type: t, card }) => shown(t, card)),
            next: "use a cardId from cards, or run: typhoon-agent card show",
        });
    if (ready.length > 1)
        throw Object.assign(new LasoError("CARD_CHOICE", "more than one card can pay: say which one", { final: true, charged: false }), {
            cards: ready.map(({ type: t, card }) => shown(t, card)),
            next: "typhoon-agent card show --id <the cardId from cards that this purchase is for: a subscription uses the reloadable one>",
        });
    throw Object.assign(new LasoError("NO_CARD", "there is no card with money on it", { final: true, charged: false }), {
        cards: found.map(({ type: t, card }) => shown(t, card)),
        next: "for a subscription or a bill: typhoon-agent reloadable plan --amount <bill> --merchant <name>. For one shop: typhoon-agent card buy",
    });
}

/**
 * One card's number, expiry, CVV and what the checkout needs with them. Laso answers with exactly
 * one of: the details; for a reloadable card made in another app, an approval the issuer emailed to
 * the owner (its id is kept, so running again never emails them twice); or an error of the issuer.
 */
export async function readCard({ laso, cardId, type, notes, sleep = sleepMs, tries = 20 }) {
    const approval = notes.approval(cardId);
    let answer;
    for (let i = 0; ; i++) {
        answer = await laso.call("GET", "/get-card-data", { query: { card_id: cardId, ...(approval ? { approval_id: approval } : {}) } });
        // A one-time card takes 7 to 10 seconds to be issued.
        if (answer?.card_details?.card_number || lower(answer?.status) !== "pending" || i >= tries)
            break;
        await sleep(3_000);
    }
    const d = answer?.card_details;
    if (d?.card_number) {
        if (approval)
            notes.setApproval(cardId, undefined);
        return { answer, details: d };
    }
    if (answer?.details_approval) {
        if (answer.details_approval.approval_id)
            notes.setApproval(cardId, answer.details_approval.approval_id);
        throw Object.assign(new LasoError("CARD_APPROVAL_NEEDED", "the card's issuer emailed your human a link to approve showing this card's details", { final: false, charged: false }), {
            tellHuman: "The card's issuer has just emailed you a link to approve showing me the card's details. Please open that email, tap Approve, and tell me when it is done.",
            next: `wait until your human says they approved, then run: typhoon-agent card show --type ${type} --id ${cardId}`,
        });
    }
    if (answer?.details_error)
        throw Object.assign(new LasoError("CARD_DETAILS_UNAVAILABLE", `the card's issuer did not return the details (${answer.details_error}). The card and its money are fine`, { final: false, charged: false }), {
            next: `wait a minute and run again: typhoon-agent card show --type ${type} --id ${cardId}. After three failures: typhoon-agent laso-link --service ${{ reloadable: "subscriptions", usa: "usa-card", intl: "intl-card" }[type]}, and give your human the link so they can read the card there`,
        });
    if (type === "intl" && lower(answer?.status) === "queued")
        throw Object.assign(new LasoError("CARD_NOT_READY", "a person at Laso is still filling this international card (usually within 24 hours)", { final: false, charged: false }), {
            next: `run again later: typhoon-agent card show --type intl --id ${cardId}`,
        });
    throw Object.assign(new LasoError("CARD_NOT_READY", `card ${cardId} is ${answer?.status ?? "not found"}: it has no details to show`, { final: ["closed", "refunded", "archived"].includes(lower(answer?.status)), charged: false }), {
        next: "typhoon-agent card list --type " + type,
    });
}

/** What a checkout needs of a card, in the shapes payment forms ask for. */
export function checkoutDetails({ answer, details: d, type, profile, billing }) {
    const year = String(d.exp_year ?? "");
    const month = String(d.exp_month ?? "").padStart(2, "0");
    const address = d.billing_address ?? (type === "reloadable" ? billing : undefined);
    return {
        cardId: answer.card_id,
        type,
        status: answer.status,
        cardNumber: d.card_number,
        expMonth: month,
        expYear: year,
        expiry: `${month}/${year.slice(-2)}`,
        cvv: d.cvv,
        balanceUsd: d.available_balance ?? dollarsOf(answer.balance),
        ...(address ? { billingAddress: address } : {}),
        ...(profile?.deliveryAddress ? { deliverTo: profile.deliveryAddress } : {}),
        ...(profile?.email ? { receiptEmail: profile.email } : {}),
        ...(type === "reloadable" && !address
            ? {
                billingAddressMissing: "Laso keeps no billing address for a reloadable card. It is the address your human gave when they verified their identity: never guess it, and never use Laso's.",
                tellHuman: "Which address did you give when you verified your identity with Laso? The shop checks the card against it, so I need it exactly as you wrote it there.",
                saveIt: "typhoon-agent reloadable billing --address '<the address>' (then card show prints it every time). Only needed if the checkout asks for a billing address.",
            }
            : {}),
    };
}

/** `text` without this card: its number (however grouped) and its CVV. */
export function withoutCard(text, { cardNumber, cvv }) {
    const digits = String(cardNumber ?? "").replace(/\D/g, "");
    let out = text;
    if (digits)
        out = out.replace(new RegExp(digits.split("").join("[ -]?"), "g"), "[card number]");
    if (cvv)
        out = out.replace(new RegExp(`(?<![0-9])${String(cvv).replace(/\D/g, "")}(?![0-9])`, "g"), "[cvv]");
    return luhn(digits) ? redactCardNumbers(out) : out;
}

/**
 * Runs a program of the agent's (its own browser script) with the card's details as one JSON object
 * on stdin, and returns what it printed without them. The program gets none of the agent's keys.
 */
export async function pipeCard(details, [program, ...args], { timeoutMs = 10 * 60_000 } = {}) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("TYPHOON_")));
    const child = spawn(program, args, { env, stdio: ["pipe", "pipe", "pipe"], timeout: timeoutMs });
    let output = "";
    for (const s of [child.stdout, child.stderr])
        s.setEncoding("utf8").on("data", (t) => (output += t));
    child.stdin.on("error", () => { }); // a program that does not read it
    child.stdin.end(JSON.stringify(details));
    const exitCode = await new Promise((done, fail) => {
        child.on("error", (e) => fail(new Error(`could not run ${program}: ${e.message}`)));
        child.on("close", (code, signal) => done(code ?? signal));
    });
    return { exitCode, output: withoutCard(output, details).slice(-8_000) };
}

/** Units of each currency for one US dollar, from a public daily table (told nothing about the bill). */
export async function usdRate(currency, send = fetch) {
    const unknown = (why) => Object.assign(new LasoError("RATE_UNKNOWN", `no exchange rate for ${currency} (${why})`, { final: true, charged: false }), {
        next: "find today's rate and pass the bill in US dollars: typhoon-agent reloadable plan --amount <USD> --merchant <name>",
    });
    let table;
    try {
        const res = await send("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(10_000) });
        table = res.ok ? await res.json() : undefined;
    }
    catch (error) {
        throw unknown(error?.message ?? "no answer");
    }
    const rate = Number(table?.rates?.[currency]);
    if (!(rate > 0))
        throw unknown(table ? "unknown currency" : "no answer");
    return rate;
}

const PENDING = new Set(["queued", "paid", "bridging", "delivered"]);
/**
 * How to pay a bill with the reloadable card, from a `reloadable balance` report: the card to use,
 * what is missing, and the one command to run next. Moves nothing. A balance that could not be read
 * is never taken for zero: then there is no plan.
 */
export function planBill({ report, bill, needUsd, merchant, rule, running }) {
    const name = `'${String(merchant).replaceAll("'", "")}'`;
    const base = { bill, neededUsd: needUsd };
    if (!report.setup.ready)
        return { ...base, action: "setup", reason: "the reloadable card's one-time setup is not finished", next: "typhoon-agent reloadable setup" };
    if (report.unknown?.length)
        throw Object.assign(new LasoError("BALANCE_UNKNOWN", `Laso or Base did not answer for: ${report.unknown.join(", ")}. An unknown balance is not zero, so there is no plan yet`, { final: false, charged: false }), {
            next: "run the same command again in a minute; do not fund or create anything meanwhile",
        });
    const cards = report.openCards.filter((c) => c.reusable !== false).sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0));
    const card = cards[0];
    const has = card?.balanceUsd ?? 0;
    const withCard = { ...base, ...(card ? { card: { cardId: card.cardId, last4: card.last4, balanceUsd: card.balanceUsd } } : { card: null }) };
    if (card && has >= needUsd)
        return { ...withCard, shortfallUsd: 0, action: "pay", reason: "the card already covers the bill: add nothing", next: `typhoon-agent card show --type reloadable --id ${card.cardId}` };
    const shortfallUsd = centsUp(needUsd - has);
    if (running)
        return { ...withCard, shortfallUsd, action: "finish-order", reason: `order ${running.order} for this service has not finished: finish it, never start another`, next: running.resume };
    const pending = report.topUps.filter((t) => PENDING.has(lower(t.status)));
    if (pending.length)
        return { ...withCard, shortfallUsd, pendingTopUps: pending, action: "wait", reason: "money is already on its way to the card: do not add more", next: "in a minute or two, run this plan again" };
    if (!card && (report.cardIssuer.balanceUsd ?? 0) >= needUsd)
        return { ...withCard, shortfallUsd: 0, action: "create", reason: "the balance covers the bill, but there is no open card", next: `typhoon-agent reloadable create --amount ${needUsd.toFixed(2)}` };
    // Laso's smallest top-up is $5. An existing card is topped up, never replaced.
    const addUsd = Math.max(5, shortfallUsd);
    const over = rule && BigInt(Math.round(addUsd * 1e6)) > rule.maxUsdcPerPurchase;
    return {
        ...withCard,
        shortfallUsd,
        addUsd,
        action: rule === undefined ? "turn-on" : over ? "over-limit" : "fund",
        reason: rule === undefined
            ? "your human has not turned on subscriptions for you"
            : over
                ? `adding $${addUsd.toFixed(2)} is above what your human allows per purchase of subscriptions ($${(Number(rule.maxUsdcPerPurchase) / 1e6).toFixed(2)})`
                : card ? "top up the card you already have: never create another" : "there is no open card yet: this funds and creates one",
        ...(rule === undefined
            ? { tellHuman: "To let me pay this bill, open the Typhoon app, go to Guardrails > Real-world, turn on subscriptions, set its limits and save." }
            : over
                ? {}
                : { next: `typhoon-agent reloadable fund --amount ${addUsd.toFixed(2)} --merchant ${name}${card ? "" : " --create"}` }),
    };
}

/**
 * Waits until a top-up is spendable on the card. Laso reports it `paid`, then `delivered`, and only
 * at `credited` can the card spend it.
 */
export async function waitForCredit({ laso, topUpId, status, timeoutMs = 4 * 60_000, pollMs = 5_000, now = () => Date.now(), sleep = sleepMs }) {
    const deadline = now() + timeoutMs;
    let last = lower(status);
    while (last !== "credited" && last !== "failed" && topUpId && now() < deadline) {
        const history = await laso.call("GET", "/list-card-transactions", { query: { limit: 20 } }).catch(() => undefined);
        const mine = history?.top_ups?.find((t) => (t.top_up_id ?? t.id) === topUpId);
        last = lower(mine?.status) || last;
        if (last !== "credited" && last !== "failed")
            await sleep(pollMs);
    }
    const open = await listCards(laso, "reloadable").then((cs) => cs.filter((c) => lower(c.status) === "open"), () => undefined);
    return { topUpStatus: last || undefined, credited: last === "credited", cards: open?.map((c) => shown("reloadable", c)) };
}

/** After a top-up: whether the card can be spent now, and the one command to run next. */
export function afterTopUp({ topUpStatus, credited, cards }, { amountText }) {
    const card = cards?.filter((c) => c.reusable !== false).sort((a, b) => (b.balanceUsd ?? 0) - (a.balanceUsd ?? 0))[0];
    const out = { topUpStatus, readyToSpend: Boolean(credited && card), ...(card ? { card } : {}) };
    if (topUpStatus === "failed")
        return { ...out, next: "Laso says this top-up failed: do not fund again. Run typhoon-agent reloadable balance and tell your human what it shows" };
    if (!credited)
        return { ...out, message: "The top-up is paid but not on the card yet. Never fund again for it.", next: "in a minute or two: typhoon-agent reloadable balance. Pay only once the top-up says credited, then: typhoon-agent card show --type reloadable" };
    if (cards === undefined)
        return { ...out, next: "typhoon-agent card show --type reloadable" };
    if (!card)
        return { ...out, next: `typhoon-agent reloadable create --amount ${amountText}` };
    return { ...out, next: `typhoon-agent card show --type reloadable --id ${card.cardId}` };
}

/** Where an order's money is now, in plain words: never "failed" without saying where it went. */
export function moneyOf(order) {
    const b = order.funding?.bridge;
    const usd = (v) => (v === undefined ? "" : `$${(Number(v) / 1e6).toFixed(2)}`);
    switch (order.state) {
        case "funding-reserved":
            return `${usd(b?.amount)} is reserved in the vault for this order (that transaction succeeded). It has not left the vault, and Laso and the shop are not paid. Resuming this order sends that same reservation; never start another order for it.`;
        case "funding":
        case "funding-unconfirmed":
            return "The transfer out of the vault started and its result is not known yet. Laso and the shop are not paid.";
        case "bridging":
            return `${usd(b?.amount)} left the vault and is on its way to this service's wallet on Base. Laso and the shop are not paid yet.`;
        case "funded":
            return "The money is on this service's wallet on Base. Laso and the shop are not paid yet.";
        case "paying":
            return "A payment to Laso may be going through. The shop is not paid.";
        case "paid":
        case "done":
        case "paid-unlinked":
            return "Laso is paid. The shop is paid only once its own page says so.";
        default:
            return "Nothing left the vault for this order.";
    }
}
