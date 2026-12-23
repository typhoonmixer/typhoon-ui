// One public snapshot for all users. No wallet, agent or user-selected token is sent to AVNU.
export async function GET() {
  try {
    const res = await fetch("https://starknet.impulse.avnu.fi/v3/tokens", {
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) throw new Error("Market data unavailable")
    const rows = await res.json()
    const volumes = []
    for (const token of rows) {
      const value = token?.starknet?.usdTradingVolume24h
      if (/^0x[\da-f]{1,64}$/i.test(token?.address) && Number.isFinite(value) && value >= 0) {
        volumes.push([token.address, value])
      }
    }
    if (!volumes.length) throw new Error("No trading volumes")
    return Response.json(volumes, {
      headers: { "Cache-Control": "public, max-age=300, s-maxage=900, stale-while-revalidate=300" },
    })
  } catch {
    return Response.json([], { status: 503, headers: { "Cache-Control": "no-store" } })
  }
}
