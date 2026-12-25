// The product's page a purchase is for (`--link`): opened before the purchase is described to the
// owner, so a link the owner is asked to approve always leads to a live product page. A link that
// does not open, lands on an error page or on the shop's home page (the product is gone), or moves
// to another site, stops the purchase before anything is paid. The
// product's photo is taken from the same page, so the owner sees what the page sells.
//
// The page and its photo are addresses a shop's page (or whoever wrote the link) chooses, so they
// are opened with `publicFetch`: it connects only to public internet addresses, checked on the
// address it really connects to (so a name that resolves, or re-resolves, to the agent's own
// network is refused), and never follows a redirect by itself: every hop is checked again.
import { lookup as dnsLookup } from "node:dns";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { isProductLink } from "./approvals.js";
import { LasoError } from "./laso.js";

const TIMEOUT_MS = 20_000;
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const MAX_PHOTO_REDIRECTS = 3;

/** Addresses that are not on the public internet: this machine, private networks, and the rest. */
const NOT_PUBLIC = new BlockList();
for (const [net, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
    ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
    ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
])
    NOT_PUBLIC.addSubnet(net, prefix, "ipv4");
// IPv6: unspecified, loopback, NAT64 (it can name a private IPv4), discard, Teredo and 6to4
// (likewise), documentation, unique local, link-local, multicast. An IPv4-mapped address
// (::ffff:a.b.c.d) needs no rule: BlockList checks it against the IPv4 ones.
for (const [net, prefix] of [
    ["::", 128], ["::1", 128], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["100::", 64], ["2001::", 32],
    ["2001:db8::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
])
    NOT_PUBLIC.addSubnet(net, prefix, "ipv6");

/** Whether `address` (an IP literal) is a public internet address. */
export function isPublicAddress(address) {
    const family = isIP(address);
    return family !== 0 && !NOT_PUBLIC.check(address, family === 6 ? "ipv6" : "ipv4");
}

const notPublic = (host, address) => Object.assign(new Error(`${host} is not on the public internet${address && address !== host ? ` (${address})` : ""}`), { code: "ENOTPUBLIC" });

/** `dns.lookup` for the connection itself: refuses a name with any address off the public internet. */
export function publicLookup(hostname, options, callback) {
    const cb = typeof options === "function" ? options : callback;
    const opts = typeof options === "object" && options !== null ? options : {};
    dnsLookup(hostname, { ...opts, all: true }, (error, addresses) => {
        if (error)
            return cb(error);
        const blocked = addresses.find((a) => !isPublicAddress(a.address));
        if (blocked || addresses.length === 0)
            return cb(notPublic(hostname, blocked?.address));
        if (opts.all)
            return cb(null, addresses);
        cb(null, addresses[0].address, addresses[0].family);
    });
}

/** A Node response as the few `fetch` Response members used here. */
function asResponse(url, res) {
    const iterator = res[Symbol.asyncIterator]();
    const body = {
        getReader: () => ({ read: () => iterator.next(), cancel: async () => res.destroy() }),
        cancel: async () => res.destroy(),
    };
    return {
        url,
        status: res.statusCode,
        ok: res.statusCode >= 200 && res.statusCode < 300,
        headers: { get: (name) => { const v = res.headers[name.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(", ") : String(v); } },
        body,
        text: async () => { const chunks = []; for await (const c of res) chunks.push(c); return Buffer.concat(chunks).toString("utf8"); },
    };
}

/**
 * One GET over https to a public internet address only (`publicLookup` on the connection; an IP
 * literal is checked directly), with no redirect followed: a 3xx comes back as it is.
 */
export function publicFetch(href, { headers = {}, signal } = {}) {
    return new Promise((resolve, reject) => {
        let u;
        try {
            u = new URL(href);
        }
        catch (e) {
            return reject(e);
        }
        if (u.protocol !== "https:")
            return reject(new Error(`${u.origin} is not https`));
        const host = u.hostname.replace(/^\[|\]$/g, "");
        if (isIP(host) && !isPublicAddress(host))
            return reject(notPublic(host));
        const req = request(u, { method: "GET", headers: { "accept-encoding": "identity", ...headers }, signal, lookup: publicLookup }, (res) => resolve(asResponse(u.href, res)));
        req.on("error", (e) => reject(signal?.aborted && signal.reason ? signal.reason : e));
        req.end();
    });
}
// What shops' "not found" pages say in their title or main heading.
const NOT_FOUND = /\b404\b|\b410\b|not found|page not found|no longer available|does not exist|n[ãa]o encontrad|p[áa]gina n[ãa]o existe|no encontrad|introuvable|nicht gefunden|non trovat|niet gevonden/i;

const site = (host) => host.toLowerCase().replace(/^www\./, "");
/** Same shop: the same host, with or without www, or one of its subdomains (shop.example → m.shop.example). */
const sameShop = (a, b) => site(a) === site(b) || site(b).endsWith(`.${site(a)}`) || site(a).endsWith(`.${site(b)}`);
const isHome = (u) => (u.pathname === "/" || u.pathname === "") && !u.search;

const broken = (link, why) => Object.assign(new LasoError("PRODUCT_LINK_BROKEN", `the product link ${link} ${why}. Find the product's real page at the shop (open it yourself and copy its address), then run the command again with that --link`, { final: true, charged: false }), { link });

function textOf(html, pattern) {
    const m = html.match(pattern);
    return m ? m[1].replace(/<[^>]*>/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, "\"").replace(/\s+/g, " ").trim() : undefined;
}

/** Reads at most MAX_BYTES of the body (enough for the head and the main heading). */
async function readSome(response) {
    if (!response.body?.getReader)
        return (await response.text()).slice(0, MAX_BYTES);
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (size < MAX_BYTES) {
        const { done, value } = await reader.read();
        if (done)
            break;
        chunks.push(value);
        size += value.length;
    }
    await reader.cancel().catch(() => { });
    return new TextDecoder().decode(Buffer.concat(chunks.map((c) => Buffer.from(c))));
}

/**
 * Opens `link` and checks it is a live product page at the same shop. Returns the address it
 * really lives at (after the shop's redirects, which is what the owner approves) and its title.
 */
export async function checkProductPage(link, { fetch: send = publicFetch, timeoutMs = TIMEOUT_MS } = {}) {
    if (!isProductLink(link))
        throw broken(link, "is not a web page address (it must start with https://)");
    const first = new URL(link);
    if (isHome(first))
        throw broken(link, "is the shop's home page, not the product's page");
    let url = first;
    let response;
    for (let hop = 0; ; hop++) {
        try {
            response = await send(url.href, {
                redirect: "manual",
                headers: { accept: "text/html,application/xhtml+xml", "accept-language": "en,*;q=0.5", "user-agent": "Mozilla/5.0 (compatible; TyphoonAgent/1.0; product page check)" },
                signal: AbortSignal.timeout(timeoutMs),
            });
        }
        catch (e) {
            throw broken(link, `did not open (${e?.name === "TimeoutError" ? "no answer" : e?.cause?.code ?? e?.message ?? "network error"})`);
        }
        if (response.status < 300 || response.status >= 400)
            break;
        const to = response.headers.get("location");
        if (!to || hop >= MAX_REDIRECTS)
            throw broken(link, "keeps redirecting");
        url = new URL(to, url);
        if (url.protocol !== "https:")
            throw broken(link, `redirects to an address that is not https (${url.origin})`);
        if (!sameShop(first.hostname, url.hostname))
            throw broken(link, `redirects to another site (${url.hostname})`);
        if (isHome(url))
            throw broken(link, "redirects to the shop's home page: the product is not there any more");
    }
    if (response.status === 401 || response.status === 403 || response.status === 429)
        throw broken(link, `could not be opened: the shop refused the check (HTTP ${response.status}). For a bill or an invoice behind a sign-in, pass the merchant's public page instead (its pricing page) and say which invoice in --cart; reloadable fund also works without --link. Otherwise use the address your own browser shows on the product's page`);
    if (response.status >= 400)
        throw broken(link, `leads to an error page (HTTP ${response.status}): the page does not exist`);
    const type = response.headers.get("content-type") ?? "";
    if (!/html/i.test(type))
        throw broken(link, `is not a web page (${type || "no content type"})`);
    const html = await readSome(response);
    const title = textOf(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i)
        ?? textOf(html, /<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:title["']/i)
        ?? textOf(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
    const heading = textOf(html, /<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if ((title && NOT_FOUND.test(title)) || (heading && NOT_FOUND.test(heading)))
        throw broken(link, `leads to a "not found" page (${title ?? heading})`);
    // Without a title or a heading there is nothing that says what is sold there.
    if (!title && !heading)
        throw broken(link, "opened an empty page");
    if (!isProductLink(url.href))
        throw broken(link, "moves to an address too long to show (over 500 characters)");
    const image = await photoOf(html, url, send, timeoutMs);
    return { link: url.href, title: (title ?? heading).slice(0, 200), ...(image ? { image } : {}) };
}

const meta = (html, name) => textOf(html, new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`, "i"))
    ?? textOf(html, new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`, "i"));

/**
 * The product's photo, as its page names it: the page's share image (og:image, which shops set to
 * the product's main photo) or, for pages without one (Amazon), the main image's large version.
 * Used only if it loads as an image over https (a few redirects, each https and opened like the
 * page); a page without one is still a product page.
 */
async function photoOf(html, page, send, timeoutMs) {
    const candidates = [
        meta(html, "og:image:secure_url"),
        meta(html, "og:image"),
        meta(html, "twitter:image"),
        textOf(html, /id=["']landingImage["'][^>]*data-old-hires=["']([^"']+)["']/i) ?? textOf(html, /data-old-hires=["']([^"']+)["'][^>]*id=["']landingImage["']/i),
        textOf(html, /id=["'](?:landingImage|imgBlkFront|ebooksImgBlkFront)["'][^>]*\ssrc=["']([^"']+)["']/i),
    ];
    for (const found of candidates) {
        if (!found)
            continue;
        let u;
        try {
            u = new URL(found, page);
        }
        catch {
            continue;
        }
        // Shops that still name the photo with http serve it over https too.
        if (u.protocol === "http:")
            u.protocol = "https:";
        if (!isProductLink(u.href))
            continue;
        try {
            const signal = AbortSignal.timeout(timeoutMs);
            let at = u;
            for (let hop = 0; ; hop++) {
                const r = await send(at.href, { redirect: "manual", headers: { accept: "image/*" }, signal });
                const to = r.status >= 300 && r.status < 400 ? r.headers.get("location") : null;
                const type = r.headers.get("content-type") ?? "";
                await r.body?.cancel?.().catch(() => { });
                if (to) {
                    const next = new URL(to, at);
                    if (hop >= MAX_PHOTO_REDIRECTS || next.protocol !== "https:" || !isProductLink(next.href))
                        break;
                    at = next;
                    continue;
                }
                if (r.ok && /^image\//i.test(type))
                    return at.href;
                break;
            }
        }
        catch {
            // Try the next one.
        }
    }
    return undefined;
}
