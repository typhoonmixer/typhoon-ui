import test from "node:test";
import assert from "node:assert/strict";
import { checkProductPage, isPublicAddress, publicFetch, publicLookup } from "../typhoon-agentic-wallet/scripts/product-page.js";

// A shop: path → [status, headers, body].
const shop = (pages) => async (url) => {
    const u = new URL(url);
    const page = pages[u.host + u.pathname + u.search];
    if (!page)
        return new Response("<html><head><title>Página não encontrada</title></head></html>", { status: 404, headers: { "content-type": "text/html" } });
    const [status, headers, body] = page;
    return new Response(body ?? null, { status, headers });
};
const html = { "content-type": "text/html; charset=utf-8" };
const product = `<html><head><meta property="og:title" content="Tech T-Shirt Preta"><title>Tech T-Shirt Preta | Insider</title></head><body><h1>Tech T-Shirt</h1></body></html>`;

async function refused(link, pages, why) {
    await assert.rejects(checkProductPage(link, { fetch: shop(pages) }), (e) => e.code === "PRODUCT_LINK_BROKEN" && why.test(e.message) && e.charged === false);
}

test("a live product page passes, at the address it really lives at", async () => {
    const pages = {
        "www.shop.example/products/tech-t-shirt": [200, html, product],
        "shop.example/p/123": [301, { location: "https://www.shop.example/products/tech-t-shirt" }],
    };
    assert.deepEqual(await checkProductPage("https://www.shop.example/products/tech-t-shirt", { fetch: shop(pages) }), { link: "https://www.shop.example/products/tech-t-shirt", title: "Tech T-Shirt Preta" });
    assert.deepEqual(await checkProductPage("https://shop.example/p/123", { fetch: shop(pages) }), { link: "https://www.shop.example/products/tech-t-shirt", title: "Tech T-Shirt Preta" });
});

test("the product's photo comes from its page, and only if it loads as an image", async () => {
    const page = (head) => [200, html, `<html><head><title>Book</title>${head}</head><body><h1>Book</h1></body></html>`];
    const img = [200, { "content-type": "image/jpeg" }, "jpg"];
    const pages = {
        "www.shop.example/p/og": page(`<meta property="og:image" content="http://www.shop.example/cdn/a.png?v=1">`),
        "www.shop.example/cdn/a.png?v=1": img,
        "www.shop.example/p/amazon": page(`<img alt="" id="landingImage" data-old-hires="https://images.example/I/71e._SL1500_.jpg" src="https://images.example/I/71e._SY342_.jpg">`),
        "images.example/I/71e._SL1500_.jpg": img,
        "www.shop.example/p/dead": page(`<meta property="og:image" content="https://www.shop.example/cdn/missing.png">`),
        "www.shop.example/p/none": page(""),
    };
    const check = (l) => checkProductPage(l, { fetch: shop(pages) });
    assert.equal((await check("https://www.shop.example/p/og")).image, "https://www.shop.example/cdn/a.png?v=1");
    assert.equal((await check("https://www.shop.example/p/amazon")).image, "https://images.example/I/71e._SL1500_.jpg");
    assert.equal((await check("https://www.shop.example/p/dead")).image, undefined);
    assert.equal((await check("https://www.shop.example/p/none")).image, undefined);
});

test("a link that leads nowhere is refused before anything is paid", async () => {
    await refused("https://www.shop.example/products/made-up", {}, /HTTP 404/);
    await refused("https://www.shop.example/products/gone", { "www.shop.example/products/gone": [410, html, "<title>Gone</title>"] }, /HTTP 410/);
    await refused("https://www.shop.example/products/soft", { "www.shop.example/products/soft": [200, html, "<title>Shop</title><h1>Page not found</h1>"] }, /not found/);
    await refused("https://www.shop.example/products/soft", { "www.shop.example/products/soft": [200, html, "<title>Ops! Página não encontrada</title>"] }, /not found/);
    await refused("https://www.shop.example/products/old", { "www.shop.example/products/old": [302, { location: "/" }] }, /home page/);
    await refused("https://www.shop.example/", {}, /home page/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [302, { location: "https://evil.example/x" }] }, /another site/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [302, { location: "http://www.shop.example/x" }] }, /not https/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [302, { location: "/products/x" }] }, /redirecting/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [403, html, "blocked"] }, /refused the check/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [200, { "content-type": "application/pdf" }, "%PDF"] }, /not a web page/);
    await refused("https://www.shop.example/products/x", { "www.shop.example/products/x": [200, html, "<html><body></body></html>"] }, /empty page/);
    await refused("http://www.shop.example/products/x", {}, /https/);
    await refused("javascript:alert(1)", {}, /https/);
    await assert.rejects(checkProductPage("https://www.shop.example/p", { fetch: async () => { throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }); } }), /did not open \(ENOTFOUND\)/);
});

test("the page and its photo are opened only on the public internet (TY-39)", async () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::"])
        assert.equal(isPublicAddress(a), false, a);
    for (const a of ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"])
        assert.equal(isPublicAddress(a), true, a);
    // An address off the public internet is refused before anything is sent.
    await assert.rejects(publicFetch("https://169.254.169.254/latest/meta-data/"), (e) => e.code === "ENOTPUBLIC");
    await assert.rejects(publicFetch("https://[::1]/"), (e) => e.code === "ENOTPUBLIC");
    await assert.rejects(publicFetch("http://shop.example/"), /not https/);
    // A name is checked on what it resolves to, by the connection's own lookup (localhost: this machine).
    for (const options of [{}, { all: true }])
        await new Promise((resolve) => publicLookup("localhost", options, (e) => { assert.equal(e?.code, "ENOTPUBLIC"); resolve(); }));
    // A product link into the agent's own network does not open.
    await assert.rejects(checkProductPage("https://192.168.1.1/products/x"), (e) => e.code === "PRODUCT_LINK_BROKEN" && /not on the public internet/.test(e.message));
});

test("a photo's redirects are followed one by one, over https only, three at most", async () => {
    const page = (src) => [200, html, `<html><head><title>Book</title><meta property="og:image" content="${src}"></head><body><h1>Book</h1></body></html>`];
    const img = [200, { "content-type": "image/jpeg" }, "jpg"];
    const hop = (to) => [302, { location: to }];
    const pages = {
        "www.shop.example/p/moved": page("https://cdn.example/a.jpg"),
        "cdn.example/a.jpg": hop("https://img.example/b.jpg"),
        "img.example/b.jpg": img,
        "www.shop.example/p/plain": page("https://cdn.example/c.jpg"),
        "cdn.example/c.jpg": hop("http://img.example/b.jpg"),
        "www.shop.example/p/loop": page("https://cdn.example/1.jpg"),
        "cdn.example/1.jpg": hop("https://cdn.example/2.jpg"),
        "cdn.example/2.jpg": hop("https://cdn.example/3.jpg"),
        "cdn.example/3.jpg": hop("https://cdn.example/4.jpg"),
        "cdn.example/4.jpg": hop("https://img.example/b.jpg"),
    };
    const check = (l) => checkProductPage(l, { fetch: shop(pages) });
    // The address the photo was found at, after its redirects.
    assert.equal((await check("https://www.shop.example/p/moved")).image, "https://img.example/b.jpg");
    // A redirect to http, or a fourth one, leaves the product without a photo (the page still passes).
    assert.equal((await check("https://www.shop.example/p/plain")).image, undefined);
    assert.equal((await check("https://www.shop.example/p/loop")).image, undefined);
});
