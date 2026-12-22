import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { patientFetch } from "./rpc.js";
// A relay on 127.0.0.1 between the local prover and TYPHOON_RPC_URL. The prover sends each read
// once, so the relay paces reads for nodes that rate-limit bursts ("Too Many Requests"). The relay sends at most
// MAX_IN_FLIGHT requests at a time and sends a refused one again (patientFetch). Its URL carries a
// random path, so another local process can't use it, and never the node's own URL (or API key).
const MAX_IN_FLIGHT = 4;
const MAX_BODY = 8 * 1024 * 1024;
/** Starts the relay for `upstream`; returns its URL and `close()`. */
export async function startRpcRelay(upstream) {
    const path = "/" + randomBytes(16).toString("hex");
    let inFlight = 0;
    const waiting = [];
    const slot = () => inFlight < MAX_IN_FLIGHT ? (inFlight++, Promise.resolve()) : new Promise((r) => waiting.push(r));
    const release = () => { const next = waiting.shift(); if (next) next(); else inFlight--; };
    const server = createServer((req, res) => {
        if (req.method !== "POST" || req.url !== path) {
            res.writeHead(404).end();
            return;
        }
        const chunks = [];
        let size = 0;
        req.on("data", (c) => {
            size += c.length;
            if (size > MAX_BODY) req.destroy();
            else chunks.push(c);
        });
        req.on("end", async () => {
            await slot();
            try {
                const r = await patientFetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: Buffer.concat(chunks) });
                const body = Buffer.from(await r.arrayBuffer());
                res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" }).end(body);
            }
            catch {
                res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32603, message: "the node could not be reached" } }));
            }
            finally {
                release();
            }
        });
    });
    await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    return {
        url: `http://127.0.0.1:${port}${path}`,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
    };
}
