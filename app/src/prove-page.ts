// The BNB prover window (prove.html). The owner's Veil proofs need many threads sharing one wasm
// memory, which a browser only gives a cross-origin isolated page; the app itself stays
// unisolated so Starknet wallet pop-ups keep working. The app opens this page and sends it the
// derives to prove over a same-origin BroadcastChannel; the private inputs never leave the device
// (the prover reads only public chain state from the RPC node).
import { proveDerive, proverAvailable } from "@/lib/typhoon/bnb/veil/prover/index.js"

type Job = { rpcUrl: string; chainId: string; deployment: Record<string, unknown>; calldata: string; block: string; programHash: string }
type In = { type: "ping" } | { type: "close" } | { type: "prove"; n: number; job: Job }

const id = location.hash.slice(1)
const text = document.getElementById("text")!
const title = document.getElementById("title")!
const hex = (b: Uint8Array) => "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")

if (!/^[0-9a-f]{32}$/.test(id)) {
  title.textContent = "Nothing to do here"
  text.textContent = "Open Typhoon and add funds to an agent."
} else {
  const channel = new BroadcastChannel(`typhoon-prover:${id}`)
  const ready = () => channel.postMessage({ type: "ready", isolated: proverAvailable() })
  let busy = false
  channel.onmessage = async (e: MessageEvent<In>) => {
    const m = e.data
    if (m.type === "ping") return ready()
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
      const proved = await proveDerive({
        ...m.job,
        block: BigInt(m.job.block),
        proverBase: new URL("prover/", location.href),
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
