// Reloadable card (Laso subscriptions service, kind 4): one-time onboarding, pre-flight
// readiness checks, read-only balance & status reporting, idempotent funding recovery, and
// single-step fund + create card flows.
import { randomUUID } from "node:crypto";
import { checksumAddress, usdcText } from "./evm.js";
import { LASO, LasoError } from "./laso.js";

const ACTIVE_TOPUP_STATUSES = new Set(["queued", "paid", "bridging", "delivered", "credited"]);
const VERIFIED_KYC_STATUSES = new Set(["verified", "approved", "completed"]);
/** Laso's API says either once the card issuer accepted the identity. */
const APPROVED_IDENTITY = new Set(["approved", "verified"]);
const IPV4_OR_IPV6 = /^(?:(?:\d{1,3}\.){3}\d{1,3}|[0-9a-fA-F:]{2,45})$/;

/**
 * `needs_information`: the primary path is collecting the missing `required_fields` from the human
 * in chat and submitting them with `reloadable setup --fields`. `verificationUrl`, when Laso gives
 * one, stays in the output as an optional secondary link.
 */
function needsInformationGuidance(fieldList, verificationUrl, before) {
    return {
        tellHuman: `Laso's card issuer needs a few additional details (${fieldList}) ${before}. Please share them with me here: your country's national ID or tax ID (such as CPF in Brazil, SSN in the US, or your country's equivalent), and your phone number with its country code. I will also confirm the name and address already saved in your profile.`
            + (verificationUrl ? ` If you prefer, you can also enter them on this page: ${verificationUrl}` : ""),
        next: "Ask your human in chat for the missing required fields: their country's national ID or tax ID (e.g. CPF in Brazil, SSN in the US, or the equivalent for their country) and phone number with country code, and confirm any name and address already saved in their Guardrails profile. Then submit them with: typhoon-agent reloadable setup --fields '<json>'. verificationUrl, if present, is an optional secondary link only.",
    };
}

export function isKycVerified(kyc) {
    if (!kyc || typeof kyc !== "object")
        return false;
    if (kyc.verified === true || kyc.kyc_verified === true)
        return true;
    return VERIFIED_KYC_STATUSES.has(String(kyc.status ?? "").toLowerCase());
}

export function extractAccountBalanceUsd(acct) {
    if (!acct || typeof acct !== "object")
        return undefined;
    for (const key of ["balance", "account_balance", "available_balance", "usdc_balance", "usd_balance"]) {
        const v = acct[key];
        if (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v)))
            return Number(v);
    }
    return undefined;
}

function normalizeTimestampMs(ts) {
    if (ts === undefined || ts === null)
        return 0;
    if (typeof ts === "string" && !/^[0-9]+(\.[0-9]+)?$/.test(ts)) {
        const parsed = Date.parse(ts);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    const n = Number(ts);
    if (!Number.isFinite(n))
        return 0;
    return n > 1e12 ? n : n * 1000;
}

/** Resolves the caller's public IP address for Laso card-issuer identity calls. */
export async function resolvePublicIp(fetchFn = fetch) {
    const endpoints = [
        { url: "https://api.ipify.org?format=json", parse: async (r) => (await r.json())?.ip },
        { url: "https://ifconfig.me/ip", parse: async (r) => (await r.text()).trim() },
    ];
    for (const ep of endpoints) {
        try {
            const res = await fetchFn(ep.url, { signal: AbortSignal.timeout(5_000) });
            if (!res.ok)
                continue;
            const ip = String((await ep.parse(res)) ?? "").trim();
            if (IPV4_OR_IPV6.test(ip))
                return ip;
        }
        catch {
            /* try next endpoint */
        }
    }
    throw new LasoError("HOLDER_IP_UNAVAILABLE", "could not determine public IP automatically; pass --holder-ip <ip>", { final: true, charged: false });
}

/** Inspects Laso's 3 one-time reloadable card setup steps without mutating state. */
export async function inspectReloadableSetup(laso) {
    const kyc = await laso.call("GET", "/get-kyc-status");
    const kycVerified = isKycVerified(kyc);
    let issuer;
    let issuerStatus = kycVerified ? "not_started" : "kyc_required";
    try {
        issuer = await laso.call("GET", "/get-card-issuer-status");
        if (issuer?.status)
            issuerStatus = String(issuer.status).toLowerCase();
    }
    catch (err) {
        if (kycVerified)
            throw err;
    }
    let identity;
    let identityShared = false;
    let identityStatus = "not_started";
    if (kycVerified && issuerStatus === "linked") {
        identity = await laso.call("GET", "/get-card-issuer-identity");
        identityShared = identity?.shared === true;
        identityStatus = String(identity?.status ?? (identityShared ? "pending" : "not_started")).toLowerCase();
    }
    const ready = kycVerified && issuerStatus === "linked" && identityShared && APPROVED_IDENTITY.has(identityStatus);
    return { ready, kyc, kycVerified, issuer, issuerStatus, identity, identityShared, identityStatus };
}

/**
 * Pre-flight gate before bridging USDC or creating a reloadable card.
 * Aborts with a clear structured error and human-friendly `tellHuman` if any of the 3 setup
 * steps (KYC verified, card issuer linked, identity shared & approved) is incomplete.
 */
export async function assertReloadableReady(laso) {
    const state = await inspectReloadableSetup(laso);
    if (state.ready)
        return state;

    const setup = {
        ready: false,
        kycVerified: state.kycVerified,
        issuerStatus: state.issuerStatus,
        identityShared: state.identityShared,
        identityStatus: state.identityStatus,
    };

    if (!state.kycVerified || state.issuerStatus === "kyc_required") {
        let kycUrl = state.issuer?.kyc_url;
        if (!kycUrl) {
            const link = await laso.call("GET", "/get-kyc-link").catch(() => undefined);
            kycUrl = link?.kyc_url;
        }
        throw Object.assign(
            new LasoError("RELOADABLE_SETUP_REQUIRED", "Laso identity verification (KYC) is required before funding or creating a reloadable card; nothing was bridged or paid", { final: true, charged: false }),
            {
                setup,
                ...(kycUrl ? { kycUrl } : {}),
                tellHuman: kycUrl
                    ? `Before I can fund or create your reloadable card, please complete a one-time identity verification with Laso: ${kycUrl}. Only you can complete it. Let me know once it is done.`
                    : "Before I can fund or create your reloadable card, please complete a one-time identity verification with Laso. Let me know once you are ready for the verification link.",
                next: "After your human completes identity verification, run: typhoon-agent reloadable setup",
            },
        );
    }

    if (state.issuerStatus !== "linked") {
        const sentTo = state.issuer?.sent_to;
        throw Object.assign(
            new LasoError("RELOADABLE_SETUP_REQUIRED", `card issuer is not linked yet (status: ${state.issuerStatus}); nothing was bridged or paid`, { final: true, charged: false }),
            {
                setup,
                tellHuman: state.issuerStatus === "code_sent"
                    ? `Before I can fund or create your reloadable card, please reply with the 6-digit verification code sent to ${sentTo ?? "your email on file"} and confirm that you consent to linking the card issuer, sharing your Laso verification with it, and accepting its terms.`
                    : "Before I can fund or create your reloadable card, we need to complete a quick one-time card issuer link (a 6-digit code sent to your email plus your consent to share your Laso verification).",
                next: state.issuerStatus === "code_sent"
                    ? "Once your human shares the 6-digit code and confirms consent, run: typhoon-agent reloadable setup --code <6-digits> --consent"
                    : "Run: typhoon-agent reloadable setup",
            },
        );
    }

    if (state.identityStatus === "rejected") {
        const reason = state.identity?.reason;
        throw Object.assign(
            new LasoError("RELOADABLE_IDENTITY_REJECTED", `card issuer declined reloadable card eligibility${reason ? ` (${reason})` : ""}; nothing was bridged or paid`, { final: true, charged: false }),
            {
                setup,
                tellHuman: `Laso's card issuer declined reloadable card eligibility for this account${reason ? ` (${reason})` : ""}. This decision is final, so we can use a one-time prepaid card instead.`,
            },
        );
    }

    if (state.identityStatus === "needs_information") {
        const requiredFields = Array.isArray(state.identity?.required_fields) ? state.identity.required_fields : [];
        const verificationUrl = state.identity?.verification_url;
        const prefill = state.identity?.prefill;
        const fieldList = requiredFields.length ? requiredFields.join(", ") : "additional identity details";
        throw Object.assign(
            new LasoError("RELOADABLE_SETUP_REQUIRED", `card issuer needs additional information (${fieldList}) before funding or creating a reloadable card; nothing was bridged or paid`, { final: true, charged: false }),
            {
                setup,
                requiredFields,
                ...(prefill ? { prefill } : {}),
                ...(verificationUrl ? { verificationUrl } : {}),
                ...needsInformationGuidance(fieldList, verificationUrl, "before activating your reloadable card"),
            },
        );
    }

    if (state.identityStatus === "pending") {
        throw Object.assign(
            new LasoError("RELOADABLE_SETUP_REQUIRED", "card issuer is still reviewing your shared verification (status: pending); nothing was bridged or paid", { final: false, charged: false }),
            {
                setup,
                tellHuman: "Laso's card issuer is still reviewing your verification (usually takes about a minute). I will check again shortly.",
                next: "Wait ~30-60 seconds, then run: typhoon-agent reloadable setup",
            },
        );
    }

    throw Object.assign(
        new LasoError("RELOADABLE_SETUP_REQUIRED", `card issuer identity is not approved yet (shared: ${state.identityShared}, status: ${state.identityStatus}); nothing was bridged or paid`, { final: true, charged: false }),
        {
            setup,
            tellHuman: "Before I can fund or create your reloadable card, please confirm that you consent to sharing your Laso identity verification with the card issuer and accepting its terms.",
            next: "Once your human confirms consent, run: typhoon-agent reloadable setup --consent",
        },
    );
}

/**
 * Single onboarding command (`reloadable setup`). Inspects KYC -> issuer link -> issuer identity
 * and automatically advances as far as Laso's API allows without sending the user to hunt through
 * a dashboard.
 */
export async function runReloadableSetup(laso, { code, consent = false, email, phone, holderIp, fields, resolveIp = resolvePublicIp, idempotencyKey = () => `typhoon-${randomUUID()}` } = {}) {
    if (email && phone)
        throw new LasoError("INVALID_ARGS", "pass only one of --email or --phone", { final: true, charged: false });

    const kyc = await laso.call("GET", "/get-kyc-status");
    const kycVerified = isKycVerified(kyc);
    if (!kycVerified) {
        const link = await laso.call("GET", "/get-kyc-link");
        const kycUrl = link?.kyc_url;
        return {
            ok: true,
            ready: false,
            step: "kyc",
            kycVerified: false,
            ...(kycUrl ? { kycUrl } : {}),
            ...(link?.expires_in ? { expiresInSeconds: link.expires_in } : {}),
            tellHuman: kycUrl
                ? `Please complete this one-time identity verification with Laso: ${kycUrl}. Only you can complete it. Let me know once it is done.`
                : "Please complete your one-time identity verification with Laso and let me know once it is done.",
            next: "After your human completes identity verification, run: typhoon-agent reloadable setup",
        };
    }

    let issuer = await laso.call("GET", "/get-card-issuer-status");
    let issuerStatus = String(issuer?.status ?? "not_started").toLowerCase();

    if (issuerStatus === "kyc_required") {
        let kycUrl = issuer?.kyc_url;
        if (!kycUrl) {
            const link = await laso.call("GET", "/get-kyc-link").catch(() => undefined);
            kycUrl = link?.kyc_url;
        }
        return {
            ok: true,
            ready: false,
            step: "kyc",
            kycVerified: false,
            ...(kycUrl ? { kycUrl } : {}),
            tellHuman: kycUrl
                ? `Please complete this one-time identity verification with Laso: ${kycUrl}. Only you can complete it. Let me know once it is done.`
                : "Please complete your one-time identity verification with Laso and let me know once it is done.",
            next: "After your human completes identity verification, run: typhoon-agent reloadable setup",
        };
    }

    // Step 2: Card issuer link (email/phone 6-digit OTP).
    if (issuerStatus !== "linked") {
        if (code) {
            if (!consent) {
                throw Object.assign(
                    new LasoError("CONSENT_REQUIRED", "explicit --consent from your human is required alongside --code", { final: true, charged: false }),
                    {
                        tellHuman: "Before I submit your 6-digit code, please also confirm that you consent to linking the card issuer, sharing your Laso identity verification with it, and accepting its terms.",
                        next: "Once your human confirms consent, run: typhoon-agent reloadable setup --code <6-digits> --consent",
                    },
                );
            }
            const verified = await laso.call("POST", "/verify-card-issuer-link", {
                body: { code: String(code).trim(), consent_accepted: true },
                idempotencyKey: idempotencyKey(),
            });
            issuer = verified;
            issuerStatus = String(verified?.status ?? "linked").toLowerCase();
        }
        else if (issuerStatus === "not_started" || email || phone) {
            const body = email ? { email } : phone ? { phone } : {};
            try {
                const started = await laso.call("POST", "/start-card-issuer-link", {
                    body,
                    idempotencyKey: idempotencyKey(),
                });
                issuer = started;
                issuerStatus = String(started?.status ?? "code_sent").toLowerCase();
                if (issuerStatus !== "linked") {
                    const sentTo = started?.sent_to;
                    return {
                        ok: true,
                        ready: false,
                        step: "issuer-code",
                        kycVerified: true,
                        issuerStatus,
                        ...(sentTo ? { sentTo } : {}),
                        tellHuman: `I sent a 6-digit verification code to ${sentTo ?? "your email on file"}. Please reply with that 6-digit code and confirm that you consent to linking the card issuer, sharing your Laso identity verification with it, and accepting its terms.`,
                        next: "Once your human replies with the code and confirms consent, run: typhoon-agent reloadable setup --code <6-digits> --consent",
                    };
                }
            }
            catch (err) {
                if (err instanceof LasoError && err.status === 400 && !email && !phone && /email|phone/i.test(err.message)) {
                    return {
                        ok: true,
                        ready: false,
                        step: "issuer-contact",
                        kycVerified: true,
                        issuerStatus: "not_started",
                        tellHuman: "Laso does not have an email address or phone number on file for your verification code. Which email address or phone number should I send the 6-digit code to?",
                        next: "Run: typhoon-agent reloadable setup --email <email> (or --phone <phone>)",
                    };
                }
                throw err;
            }
        }
        else {
            const sentTo = issuer?.sent_to;
            return {
                ok: true,
                ready: false,
                step: "issuer-code",
                kycVerified: true,
                issuerStatus,
                ...(sentTo ? { sentTo } : {}),
                tellHuman: `A 6-digit verification code was sent to ${sentTo ?? "your email on file"}. Please reply with that 6-digit code and confirm that you consent to linking the card issuer, sharing your Laso identity verification with it, and accepting its terms.`,
                next: "Once your human replies with the code and confirms consent, run: typhoon-agent reloadable setup --code <6-digits> --consent",
            };
        }
    }

    // Step 3: Card issuer identity share (chained immediately after verify-card-issuer-link when --consent is set).
    let identity = await laso.call("GET", "/get-card-issuer-identity");
    let identityShared = identity?.shared === true;
    let identityStatus = String(identity?.status ?? (identityShared ? "pending" : "not_started")).toLowerCase();

    if (fields && typeof fields === "object" && Object.keys(fields).length > 0) {
        const ip = holderIp || (await resolveIp());
        const submitted = await laso.call("POST", "/submit-card-issuer-identity", {
            body: { fields, holder_ip: ip },
            idempotencyKey: idempotencyKey(),
        });
        identity = submitted ?? (await laso.call("GET", "/get-card-issuer-identity"));
        identityShared = identity?.shared !== false;
        identityStatus = String(identity?.status ?? "pending").toLowerCase();
    }
    else if (!identityShared || identityStatus === "not_started") {
        if (!consent) {
            return {
                ok: true,
                ready: false,
                step: "identity-consent",
                kycVerified: true,
                issuerStatus: "linked",
                identityShared: false,
                identityStatus,
                tellHuman: "Your card issuer is linked. Please confirm that you consent to sharing your Laso identity verification with the card issuer and accepting its terms.",
                next: "Once your human confirms consent, run: typhoon-agent reloadable setup --consent",
            };
        }
        const ip = holderIp || (await resolveIp());
        const shared = await laso.call("POST", "/share-card-issuer-identity", {
            body: { consent_accepted: true, holder_ip: ip },
            idempotencyKey: idempotencyKey(),
        });
        identity = shared?.status ? shared : await laso.call("GET", "/get-card-issuer-identity");
        identityShared = identity?.shared !== false;
        identityStatus = String(identity?.status ?? "pending").toLowerCase();
    }

    if (APPROVED_IDENTITY.has(identityStatus) && identityShared) {
        return {
            ok: true,
            ready: true,
            step: "ready",
            kycVerified: true,
            issuerStatus: "linked",
            identityShared: true,
            identityStatus: "approved",
            message: "Reloadable card setup is complete. You can now fund the balance and create cards.",
        };
    }

    if (identityStatus === "needs_information") {
        const requiredFields = Array.isArray(identity?.required_fields) ? identity.required_fields : [];
        const verificationUrl = identity?.verification_url;
        const prefill = identity?.prefill;
        const fieldList = requiredFields.length ? requiredFields.join(", ") : "additional identity details";
        return {
            ok: true,
            ready: false,
            step: "identity-fields",
            kycVerified: true,
            issuerStatus: "linked",
            identityShared,
            identityStatus,
            requiredFields,
            ...(prefill ? { prefill } : {}),
            ...(verificationUrl ? { verificationUrl } : {}),
            ...needsInformationGuidance(fieldList, verificationUrl, "to finish activating your reloadable card"),
        };
    }

    if (identityStatus === "rejected") {
        return {
            ok: true,
            ready: false,
            step: "identity-rejected",
            kycVerified: true,
            issuerStatus: "linked",
            identityShared,
            identityStatus,
            ...(identity?.reason ? { reason: identity.reason } : {}),
            tellHuman: `Laso's card issuer declined reloadable card eligibility for this account${identity?.reason ? ` (${identity.reason})` : ""}. This decision is final, so we can use a one-time prepaid card instead.`,
        };
    }

    return {
        ok: true,
        ready: false,
        step: "identity-pending",
        kycVerified: true,
        issuerStatus: "linked",
        identityShared,
        identityStatus: identityStatus || "pending",
        tellHuman: "Your verification has been shared with the card issuer and is under review (usually takes about a minute). I will check again shortly.",
        next: "Wait ~30-60 seconds, then run: typhoon-agent reloadable setup",
    };
}

/**
 * Read-only snapshot of Base wallet USDC, Laso account balance, card issuer balance, top-ups, cards,
 * and setup. What could not be read is absent and named in `unknown`: it is never shown as zero.
 */
export async function readReloadableBalance({ laso, base, wallet }) {
    const [baseUsdc, accountBal, setup, deposit, history, cardsData] = await Promise.all([
        base.usdcBalance(wallet).catch(() => undefined),
        laso.call("GET", "/get-account-balance").catch(() => undefined),
        inspectReloadableSetup(laso),
        laso.call("GET", "/get-card-deposit-address").catch(() => undefined),
        laso.call("GET", "/list-card-transactions", { query: { limit: 20 } }).catch(() => undefined),
        laso.call("GET", "/get-card-data", { query: { card_type: LASO.CARD_TYPES.reloadable } }).catch(() => undefined),
    ]);

    const lasoAccountBalanceUsd = extractAccountBalanceUsd(accountBal);
    const amountOf = (v) => (v === undefined || v === null || !Number.isFinite(Number(v)) ? undefined : Number(v));
    const cardList = Array.isArray(cardsData?.cards) ? cardsData.cards : undefined;
    // Without a linked issuer Laso has no issuer balance, history or cards to give: that is not an unknown.
    const linked = setup.issuerStatus === "linked";
    const unknown = [
        ...(baseUsdc === undefined ? ["USDC on Base"] : []),
        ...(lasoAccountBalanceUsd === undefined ? ["Laso account balance"] : []),
        ...(linked && amountOf(deposit?.balance) === undefined ? ["card issuer balance"] : []),
        ...(linked && history === undefined ? ["top-ups"] : []),
        ...(linked && cardList === undefined ? ["cards"] : []),
        ...(cardList ?? []).filter((c) => String(c.status ?? "").toLowerCase() === "open" && amountOf(c.balance) === undefined).map((c) => `balance of card ${c.last4 ?? c.card_id}`),
    ];
    const topUps = (Array.isArray(history?.top_ups) ? history.top_ups : []).map((t) => ({
        topUpId: t.top_up_id ?? t.id,
        amountUsd: Number(t.amount ?? t.funded_usd ?? 0),
        status: t.status,
        ...(t.created_at ? { createdAt: new Date(normalizeTimestampMs(t.created_at)).toISOString() } : {}),
    }));
    const withdrawals = (Array.isArray(history?.card_events) ? history.card_events : [])
        .filter((e) => e?.event_type === "withdrawal" || e?.event_type === "withdrawalCompleted")
        .map((e) => ({
            eventType: e.event_type,
            withdrawalId: e.withdrawal_id ?? e.id,
            amountUsd: Number(e.amount ?? 0),
            ...(e.destination_address ? { destinationAddress: e.destination_address } : {}),
            ...(e.created_at ? { createdAt: new Date(normalizeTimestampMs(e.created_at)).toISOString() } : {}),
        }));
    const cards = (cardList ?? []).map((c) => ({
        cardId: c.card_id,
        last4: c.last4,
        expiry: c.expiry,
        status: c.status,
        balanceUsd: amountOf(c.balance),
        spendLimitUsd: amountOf(c.spend_limit),
        reusable: c.reusable,
    }));
    const openCards = cards.filter((c) => String(c.status ?? "").toLowerCase() === "open");

    return {
        ok: true,
        wallet,
        baseWalletUsdc: baseUsdc !== undefined ? usdcText(baseUsdc) : undefined,
        ...(lasoAccountBalanceUsd !== undefined ? { accountBalance: lasoAccountBalanceUsd, lasoAccountBalanceUsd } : {}),
        cardIssuer: {
            balanceUsd: deposit?.balance !== undefined ? Number(deposit.balance) : undefined,
            withdrawableUsd: deposit?.withdrawable !== undefined ? Number(deposit.withdrawable) : undefined,
        },
        topUps,
        ...(withdrawals.length ? { withdrawals } : {}),
        ...(cardList || !linked ? { openCards, cards } : {}),
        ...(unknown.length ? { unknown, warning: "What is listed in unknown could not be read. It is not zero: do not fund or create anything until it is known." } : {}),
        ...(openCards.length ? { next: `to pay with the card: typhoon-agent card show --type reloadable${openCards.length === 1 ? ` --id ${openCards[0].cardId}` : " --id <cardId>"}` } : {}),
        setup: {
            ready: setup.ready,
            kyc: { verified: setup.kycVerified, ...(setup.kyc?.status ? { status: setup.kyc.status } : {}) },
            issuer: { status: setup.issuerStatus },
            identity: {
                shared: setup.identityShared,
                status: setup.identityStatus,
                ...(setup.identity?.required_fields?.length ? { requiredFields: setup.identity.required_fields } : {}),
                ...(setup.identity?.verification_url ? { verificationUrl: setup.identity.verification_url } : {}),
            },
        },
    };
}

/**
 * Idempotency check before attempting x402 payment on a `reloadable-fund` order.
 * Detects:
 *   1. An already in-flight or settled top-up (`queued`, `paid`, `bridging`, `delivered`, `credited`)
 *      matching the order's amount and timeframe.
 *   2. Base wallet already spent while the card issuer balance already covers the order.
 *   3. Base wallet already spent into the Laso account balance (automatically moves it to the card
 *      for free via `POST /fund-card-from-account-balance`).
 * Returns a result object to mark the order paid without charging Base again, or `undefined` when
 * normal x402 payment should proceed.
 */
export async function checkReloadableAlreadyFunded({ laso, base, wallet, order }) {
    const targetUsd = Number(order.amountText);
    const price = order.price !== undefined ? BigInt(order.price) : undefined;
    const sinceMs = (order.createdAt ?? 0) - 120_000;

    const [history, deposit, baseHeld, accountBal] = await Promise.all([
        laso.call("GET", "/list-card-transactions", { query: { limit: 20 } }).catch(() => undefined),
        laso.call("GET", "/get-card-deposit-address").catch(() => undefined),
        base.usdcBalance(wallet).catch(() => undefined),
        laso.call("GET", "/get-account-balance").catch(() => undefined),
    ]);

    const issuerBalanceUsd = deposit?.balance !== undefined ? Number(deposit.balance) : undefined;
    const topUps = Array.isArray(history?.top_ups) ? history.top_ups : [];
    const matchingTopUp = topUps.find((t) => {
        const status = String(t.status ?? "").toLowerCase();
        if (!ACTIVE_TOPUP_STATUSES.has(status))
            return false;
        const amt = Number(t.amount ?? t.funded_usd ?? NaN);
        if (!Number.isFinite(amt) || Math.abs(amt - targetUsd) > 0.01)
            return false;
        const ts = normalizeTimestampMs(t.created_at ?? t.timestamp);
        return ts === 0 || ts >= sinceMs;
    });

    if (matchingTopUp) {
        return {
            topUpId: matchingTopUp.top_up_id ?? matchingTopUp.id,
            status: matchingTopUp.status,
            fundedUsd: Number(matchingTopUp.amount ?? matchingTopUp.funded_usd ?? targetUsd),
            ...(issuerBalanceUsd !== undefined ? { issuerBalanceUsd } : {}),
            recoveredFrom: "existing-top-up",
        };
    }

    const baseShort = price !== undefined && baseHeld !== undefined && baseHeld < price;
    if (baseShort) {
        if (issuerBalanceUsd !== undefined && issuerBalanceUsd + 0.001 >= targetUsd) {
            return {
                status: "credited",
                fundedUsd: targetUsd,
                issuerBalanceUsd,
                recoveredFrom: "issuer-balance",
            };
        }
        const lasoAcctUsd = extractAccountBalanceUsd(accountBal);
        if (lasoAcctUsd !== undefined && lasoAcctUsd + 0.001 >= targetUsd) {
            const moved = await laso.call("POST", "/fund-card-from-account-balance", {
                body: { amount: targetUsd },
                idempotencyKey: `typhoon-recover-${order.id}`,
            });
            return {
                topUpId: moved?.top_up_id,
                status: moved?.status ?? "queued",
                fundedUsd: Number(moved?.funded_usd ?? targetUsd),
                ...(issuerBalanceUsd !== undefined ? { issuerBalanceUsd } : {}),
                recoveredFrom: "laso-account-balance",
            };
        }
    }

    return undefined;
}

/** Moves already-settled USDC from the Laso account balance onto the reloadable card for free. */
export async function fundReloadableFromAccountBalance({ laso, amountText, idempotencyKey = `typhoon-acct-${randomUUID()}` }) {
    await assertReloadableReady(laso);
    const amount = Number(amountText);
    const accountBal = await laso.call("GET", "/get-account-balance").catch(() => undefined);
    const availableUsd = extractAccountBalanceUsd(accountBal);
    if (availableUsd !== undefined && availableUsd + 0.001 < amount) {
        throw new LasoError("LASO_ACCOUNT_BALANCE_LOW", `Laso account balance is $${availableUsd.toFixed(2)}, below the $${amountText} requested; nothing was moved`, { final: true, charged: false });
    }
    const res = await laso.call("POST", "/fund-card-from-account-balance", {
        body: { amount },
        idempotencyKey,
    });
    return {
        topUpId: res?.top_up_id,
        status: res?.status ?? "queued",
        fundedUsd: Number(res?.funded_usd ?? amount),
        ...(availableUsd !== undefined ? { previousAccountBalanceUsd: availableUsd } : {}),
    };
}

/**
 * Polls `GET /get-card-deposit-address` briefly until `balance >= amount`, then calls free
 * `POST /create-reloadable-card`. If the deposit is still confirming when the timeout elapses,
 * returns `{ created: false, confirming: true, next }` cleanly so the caller can create the card
 * later without re-funding.
 */
export async function waitAndCreateReloadableCard({
    laso,
    wallet,
    amountText,
    reusable = true,
    pollMs = 3_000,
    timeoutMs = 45_000,
    now = () => Date.now(),
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    idempotencyKey,
}) {
    const amount = Number(amountText);
    const deadline = now() + timeoutMs;
    let lastBalance = 0;

    for (;;) {
        const deposit = await laso.call("GET", "/get-card-deposit-address");
        lastBalance = Number(deposit?.balance ?? 0);
        if (lastBalance + 0.001 >= amount) {
            const answer = await laso.call("POST", "/create-reloadable-card", {
                body: { usd_amount: amount, reusable },
                idempotencyKey: idempotencyKey ?? `typhoon-${wallet}-${amountText}-${new Date(now()).toISOString().slice(0, 16)}`,
            });
            const c = answer?.card ?? {};
            return {
                created: true,
                issuerBalanceUsd: lastBalance,
                card: {
                    cardId: c.card_id,
                    last4: c.last4,
                    expiry: c.expiry,
                    status: c.status,
                    balanceUsd: c.balance,
                    spendLimitUsd: c.spend_limit,
                    reusable: c.reusable,
                },
                next: `typhoon-agent card show --type reloadable --id ${c.card_id}`,
            };
        }
        if (now() >= deadline) {
            return {
                created: false,
                confirming: true,
                issuerBalanceUsd: lastBalance,
                neededUsd: amount,
                next: `typhoon-agent reloadable create --amount ${amountText}${reusable ? " --reusable" : " --single-use"}`,
            };
        }
        await sleep(pollMs);
    }
}

/**
 * Checks `GET /get-account-balance` before bridging or making an x402 payment.
 * If the Laso account balance already covers `amountText`, moves it onto the reloadable card for
 * free via `POST /fund-card-from-account-balance` (and creates the card when `create` is true).
 * Returns `undefined` when the Laso account balance does not cover the requested amount.
 */
export async function tryAutoFundFromLasoBalance({
    laso,
    wallet,
    amountText,
    create = false,
    reusable = true,
    pollMs,
    timeoutMs,
    now,
    sleep,
    idempotencyKey = `typhoon-auto-acct-${randomUUID()}`,
}) {
    const amount = Number(amountText);
    const accountBal = await laso.call("GET", "/get-account-balance").catch(() => undefined);
    const availableUsd = extractAccountBalanceUsd(accountBal);
    if (availableUsd === undefined || availableUsd + 0.001 < amount)
        return undefined;
    const res = await laso.call("POST", "/fund-card-from-account-balance", {
        body: { amount },
        idempotencyKey,
    });
    const funded = {
        topUpId: res?.top_up_id,
        status: res?.status ?? "queued",
        fundedUsd: Number(res?.funded_usd ?? amount),
        fundedFrom: "laso-account-balance",
        bridged: false,
        previousAccountBalanceUsd: availableUsd,
    };
    if (!create) {
        return {
            ok: true,
            ...funded,
            next: `typhoon-agent reloadable create --amount ${amountText}${reusable ? " --reusable" : " --single-use"}`,
        };
    }
    const created = await waitAndCreateReloadableCard({
        laso,
        wallet,
        amountText,
        reusable,
        ...(pollMs !== undefined ? { pollMs } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(now !== undefined ? { now } : {}),
        ...(sleep !== undefined ? { sleep } : {}),
    });
    if (created.created) {
        return {
            ok: true,
            ...funded,
            issuerBalanceUsd: created.issuerBalanceUsd,
            card: created.card,
            cardId: created.card.cardId,
            next: created.next,
        };
    }
    return {
        ok: true,
        ...funded,
        confirming: true,
        issuerBalanceUsd: created.issuerBalanceUsd,
        neededUsd: created.neededUsd,
        message: "Top-up from Laso account balance submitted and still confirming. Run the next command once the balance reflects the deposit (do not re-fund).",
        next: created.next,
    };
}

/**
 * Withdraws unused reloadable card issuer balance as USDC on Base directly to the subscriptions
 * service's own derived Base wallet w_k (or to the Laso account balance when `toLasoBalance` is
 * true). Never accepts an arbitrary destination address.
 */
export async function withdrawReloadableBalance({
    laso,
    wallet,
    amountText,
    all = false,
    cardId,
    toLasoBalance = false,
    idempotencyKey,
}) {
    if (all && amountText !== undefined)
        throw new Error("pass either --amount or --all, not both");
    if (!all && amountText === undefined)
        throw new Error("pass --amount <USD> or --all");

    const ownWallet = checksumAddress(wallet);
    if (laso?.address && laso.address.toLowerCase() !== ownWallet.toLowerCase()) {
        throw new LasoError("TY_SERVICE_ROUTE", "withdrawal destination must match the subscriptions service's own derived Base wallet", { final: true, charged: false });
    }

    const issuer = await laso.call("GET", "/get-card-issuer-status");
    const issuerStatus = String(issuer?.status ?? "not_started").toLowerCase();
    if (issuerStatus !== "linked") {
        throw new LasoError("RELOADABLE_SETUP_REQUIRED", `card issuer is not linked (status: ${issuerStatus}); nothing was withdrawn`, { final: true, charged: false });
    }

    const fetchCards = () => laso.call("GET", "/get-card-data", { query: { card_type: LASO.CARD_TYPES.reloadable } });
    const [deposit, cardsData] = await Promise.all([
        laso.call("GET", "/get-card-deposit-address").catch(() => undefined),
        cardId ? fetchCards() : Promise.resolve(undefined),
    ]);

    let card;
    if (cardId) {
        const list = Array.isArray(cardsData?.cards) ? cardsData.cards : [];
        const match = list.find((c) => c.card_id === cardId);
        if (!match) {
            throw new LasoError("CARD_NOT_FOUND", `reloadable card ${cardId} was not found on this account`, { final: true, charged: false });
        }
        card = {
            cardId: match.card_id,
            last4: match.last4,
            status: match.status,
            balanceUsd: Number(match.balance ?? 0),
        };
    }

    const balanceUsd = deposit?.balance !== undefined ? Number(deposit.balance) : undefined;
    let withdrawableUsd = deposit?.withdrawable !== undefined ? Number(deposit.withdrawable) : balanceUsd;
    if (withdrawableUsd !== undefined && !Number.isFinite(withdrawableUsd))
        withdrawableUsd = undefined;

    // When the issuer's withdrawable balance cannot be read, `--all` falls back to the card
    // balance reported by `GET /get-card-data`: the matched `--card`, or the single open card.
    if (all && withdrawableUsd === undefined) {
        let fallback;
        if (card) {
            fallback = card.balanceUsd;
        }
        else {
            const data = await fetchCards().catch(() => undefined);
            const open = (Array.isArray(data?.cards) ? data.cards : [])
                .filter((c) => String(c.status ?? "").toLowerCase() === "open");
            if (open.length > 1) {
                throw new LasoError("WITHDRAW_CARD_REQUIRED", "could not read withdrawable reloadable card balance from Laso and more than one reloadable card is open; pass --card <id> or --amount <USD>", { final: true, charged: false });
            }
            if (open.length === 1) {
                const c = open[0];
                fallback = c.balance !== undefined && c.balance !== null ? Number(c.balance) : undefined;
                card = { cardId: c.card_id, last4: c.last4, status: c.status, balanceUsd: fallback };
            }
        }
        if (fallback !== undefined && Number.isFinite(fallback))
            withdrawableUsd = fallback;
    }

    let amount;
    let resolvedAmountText;
    if (all) {
        if (withdrawableUsd === undefined || !Number.isFinite(withdrawableUsd)) {
            throw new LasoError("WITHDRAW_BALANCE_UNAVAILABLE", "could not read withdrawable reloadable card balance from Laso; pass --card <id> or --amount <USD>", { final: false, charged: false });
        }
        const floored = Math.floor(withdrawableUsd * 100 + 1e-9) / 100;
        if (floored < 2) {
            throw new LasoError("WITHDRAW_BELOW_MINIMUM", `withdrawable reloadable card balance ($${floored.toFixed(2)}) is below Laso's $2.00 minimum withdrawal`, { final: true, charged: false });
        }
        amount = Math.min(floored, 10000);
        resolvedAmountText = amount.toFixed(2);
    }
    else {
        amount = Number(amountText);
        if (!Number.isFinite(amount) || amount < 2 || amount > 10000) {
            throw new LasoError("WITHDRAW_AMOUNT_RANGE", "reloadable card withdrawal amount must be between $2 and $10,000", { final: true, charged: false });
        }
        resolvedAmountText = amount.toFixed(2);
        if (withdrawableUsd !== undefined && Number.isFinite(withdrawableUsd) && amount > withdrawableUsd + 0.001) {
            throw new LasoError(
                "INSUFFICIENT_WITHDRAWABLE_BALANCE",
                `requested $${resolvedAmountText} exceeds withdrawable reloadable card balance ($${withdrawableUsd.toFixed(2)}${balanceUsd !== undefined ? `; total issuer balance $${balanceUsd.toFixed(2)}` : ""})`,
                { final: true, charged: false },
            );
        }
    }

    const body = toLasoBalance ? { amount } : { amount, destination_address: ownWallet };
    const key = idempotencyKey ?? `typhoon-withdraw-${ownWallet}-${resolvedAmountText}-${new Date().toISOString().slice(0, 16)}`;
    const answer = await laso.call("POST", "/withdraw-card-balance", { body, idempotencyKey: key });

    const usdcBaseUnits = String(Math.round(amount * 1e6));
    const destination = toLasoBalance ? "laso_balance" : "base_wallet";
    const destinationAddress = toLasoBalance ? (answer?.destination_address ?? undefined) : ownWallet;

    return {
        ok: true,
        withdrawalId: answer?.withdrawal_id ?? answer?.id,
        status: answer?.status ?? "requested",
        amountUsd: amount,
        amountText: resolvedAmountText,
        feeUsd: 0,
        destination,
        ...(destinationAddress ? { destinationAddress } : {}),
        chain: "base",
        token: "USDC",
        ...(card ? { card } : {}),
        cardIssuer: {
            ...(balanceUsd !== undefined ? { balanceUsd } : {}),
            ...(withdrawableUsd !== undefined ? { withdrawableUsd } : {}),
        },
        tellHuman: toLasoBalance
            ? `I requested a $${resolvedAmountText} withdrawal from your reloadable card balance to your Laso account balance (no fee). It usually settles within a few minutes.`
            : `I requested a $${resolvedAmountText} USDC withdrawal from your reloadable card balance to your Typhoon subscriptions Base wallet (${ownWallet}, no fee). The card issuer usually pays out on Base within a few minutes and will email you when it is sent.`,
        next: toLasoBalance
            ? "Wait a few minutes, then check: typhoon-agent reloadable balance"
            : [
                "Wait a few minutes, then verify the Base USDC payout arrived: typhoon-agent reloadable balance",
                `To return that Base USDC to your Starknet Typhoon vault: typhoon-agent bridge-in --chain base --amount ${usdcBaseUnits} (requires a small amount of Base ETH on ${ownWallet} for gas to submit the CCTP burn), then typhoon-agent claim --chain base --tx <0xBURN_TX_HASH>`,
            ],
    };
}
