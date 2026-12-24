// The BNB prover window (prove.html). The owner's Veil proofs need many threads sharing one wasm
// memory, which a browser only gives a cross-origin isolated page; the app itself stays
// unisolated so Starknet wallet pop-ups keep working. The app opens this page and sends it the
// derives to prove over a same-origin BroadcastChannel; the private inputs never leave the device
// (the prover reads only public chain state from the RPC node).
import { proveDerive, proverAvailable } from "@/lib/typhoon/bnb/veil/prover/index.js"

type Chain = { rpcUrl: string; deployment: { universe: string[]; extension: string[] } & Record<string, unknown> }
type Job = Chain & { chainId: string; calldata: string; block: string; programHash: string }
type In = { type: "ping" } | { type: "close" } | { type: "warm"; chain: Chain } | { type: "prove"; n: number; job: Job }

const id = location.hash.slice(1)
const text = document.getElementById("text")!
const title = document.getElementById("title")!
const hex = (b: Uint8Array) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")

// The code of the contracts a proof covers, address → code. It never changes, so it is read once per
// window, while the owner still signs: the prover then starts on an open connection and with a
// request less. Nothing rests on it: the program hash and the state proofs cover the code.
const code: Record<string, string> = {}
let reading: Promise<void> = Promise.resolve()

async function readCode({ rpcUrl, deployment }: Chain) {
  const missing = [...deployment.universe, ...deployment.extension].map((a) => a.toLowerCase()).filter((a) => !code[a])
  if (missing.length === 0) return
  const body = missing.map((a, i) => ({ jsonrpc: "2.0", id: i, method: "eth_getCode", params: [a, "latest"] }))
  const res = await fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) })
  for (const r of (await res.json()) as { id: number; result?: string }[]) if (r.result && r.result !== "0x") code[missing[r.id]] = r.result
}
/** Reads what is missing of it, once at a time. A failure is no matter: the prover asks for itself. */
const warm = (chain: Chain) => (reading = reading.then(() => readCode(chain)).catch(() => {}))

if (!/^[0-9a-f]{32}$/.test(id)) {
  title.textContent = "Nothing to do here"
  text.textContent = "Open Typhoon and add funds to an agent."
} else {
  const channel = new BroadcastChannel(`typhoon-prover:${id}`)
  const ready = () => channel.postMessage({ type: "ready", isolated: proverAvailable() })
  let busy = false
  // the prover itself, into the browser's cache
  const proverBase = new URL("prover/", location.href)
  void fetch(new URL("pkg-threads/typhoon_evm_prover_wasm_bg.wasm", proverBase)).then((r) => r.arrayBuffer(), () => {})
  channel.onmessage = async (e: MessageEvent<In>) => {
    const m = e.data
    if (m.type === "ping") return ready()
    if (m.type === "warm") return void warm(m.chain)
    if (m.type === "close") {
      channel.close()
      window.close()
      title.textContent = "Done"
      text.textContent = "You can close this window."
      return
    }
    if (m.type !== "prove" || busy) return
    busy = true
    try {
      await warm(m.job)
      const proved = await proveDerive({
        ...m.job,
        deployment: { ...m.job.deployment, code },
        block: BigInt(m.job.block),
        proverBase,
        onLog: (line) => channel.postMessage({ type: "log", n: m.n, line }),
      })
      channel.postMessage({ type: "done", n: m.n, statement: proved.statement, envelope: hex(proved.envelope) })
    } catch (err) {
      channel.postMessage({ type: "error", n: m.n, message: err instanceof Error ? err.message : String(err) })
    } finally {
      busy = false
    }
  }
  ready()
}
