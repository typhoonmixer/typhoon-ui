import { RpcProvider } from "starknet";
// The agent's node (TYPHOON_RPC_URL). Public and keyed nodes alike refuse bursts ("Too Many
// Requests", -32029, -32011): a refused read waits and is sent again instead of failing the command.
const RATE_LIMITED = /-32029|-32011|too many requests|rate limit|cu limit|request too fast/i;
const ATTEMPTS = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function patientFetch(input, init) {
    for (let attempt = 1;; attempt++) {
        const res = await fetch(input, init);
        if (attempt >= ATTEMPTS)
            return res;
        let limited = res.status === 429 || res.status === 503;
        if (!limited && res.ok)
            limited = RATE_LIMITED.test(await res.clone().text());
        if (!limited)
            return res;
        await sleep(500 * 2 ** (attempt - 1) + Math.random() * 300);
    }
}
/** A starknet.js provider for `nodeUrl` that retries reads the node refused for rate. */
export function rpcProvider(nodeUrl, opts = {}) {
    return new RpcProvider({ ...opts, nodeUrl, baseFetch: patientFetch });
}
