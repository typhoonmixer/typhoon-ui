import { RpcProvider } from "starknet"

// The app's read node. Public and keyed nodes alike refuse bursts ("Too Many Requests", -32029,
// -32011): a refused read waits and is sent again instead of failing the page.

const RATE_LIMITED = /-32029|-32011|too many requests|rate limit|cu limit|request too fast/i
const ATTEMPTS = 5

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function patientFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(input, init)
    if (attempt >= ATTEMPTS) return res
    let limited = res.status === 429 || res.status === 503
    if (!limited && res.ok) limited = RATE_LIMITED.test(await res.clone().text())
    if (!limited) return res
    await sleep(400 * 2 ** (attempt - 1) + Math.random() * 300)
  }
}

export function readProvider(nodeUrl: string, opts: Omit<ConstructorParameters<typeof RpcProvider>[0] & object, "nodeUrl" | "baseFetch"> = {}): RpcProvider {
  return new RpcProvider({ ...opts, nodeUrl, baseFetch: patientFetch })
}
