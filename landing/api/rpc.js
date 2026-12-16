// The app's Starknet read node. Forwards read-only JSON-RPC calls from the app's own pages to the
// private node in the server environment (VITE_RPC_URL here, RPC_URL preferred), so its API key is
// never sent to a browser. Writes go through the wallet or the paymaster, never here.

const READ_METHODS = new Set([
  "starknet_specVersion",
  "starknet_chainId",
  "starknet_blockNumber",
  "starknet_blockHashAndNumber",
  "starknet_syncing",
  "starknet_getBlockWithTxHashes",
  "starknet_getBlockWithTxs",
  "starknet_getBlockWithReceipts",
  "starknet_getBlockTransactionCount",
  "starknet_getStateUpdate",
  "starknet_getStorageAt",
  "starknet_getStorageProof",
  "starknet_getNonce",
  "starknet_getClassHashAt",
  "starknet_getClassAt",
  "starknet_getClass",
  "starknet_call",
  "starknet_getEvents",
  "starknet_getTransactionByHash",
  "starknet_getTransactionByBlockIdAndIndex",
  "starknet_getTransactionReceipt",
  "starknet_getTransactionStatus",
  "starknet_getMessagesStatus",
  "starknet_estimateFee",
  "starknet_estimateMessageFee",
  "starknet_simulateTransactions",
])

const MAX_BODY = 512 * 1024
const MAX_BATCH = 50

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } })

function sameOrigin(request) {
  const origin = request.headers.get("origin")
  if (!origin) return false
  try {
    const host = request.headers.get("x-forwarded-host") || request.headers.get("host")
    return new URL(origin).host === host
  } catch {
    return false
  }
}

export async function POST(request) {
  const upstream = (process.env.RPC_URL || process.env.VITE_RPC_URL || "").trim()
  if (!upstream) return json(503, { error: "no node configured" })
  if (!sameOrigin(request)) return json(403, { error: "forbidden" })
  const text = await request.text()
  if (text.length > MAX_BODY) return json(413, { error: "too large" })
  let body
  try {
    body = JSON.parse(text)
  } catch {
    return json(400, { error: "bad json" })
  }
  const calls = Array.isArray(body) ? body : [body]
  if (calls.length === 0 || calls.length > MAX_BATCH) return json(400, { error: "bad batch" })
  for (const c of calls) {
    if (!c || typeof c !== "object" || !READ_METHODS.has(c.method)) return json(403, { error: "method not allowed" })
  }
  const res = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: text })
  return new Response(await res.text(), {
    status: res.status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })
}

export function GET() {
  return json(405, { error: "POST only" })
}
