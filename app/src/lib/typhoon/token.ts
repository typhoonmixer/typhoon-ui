// Reading a token's own details (decimals, symbol) from its contract, so the owner is never asked
// for them. Pure helpers: the store makes the calls.

/** A Cairo string as `symbol()` returns it: one short-string felt, or a ByteArray (older vs newer tokens). */
export function decodeCairoString(felts: string[]): string | undefined {
  const text = (hex: string, bytes?: number): string => {
    let h = BigInt(hex).toString(16)
    if (bytes !== undefined) h = h.padStart(bytes * 2, "0")
    else if (h.length % 2) h = `0${h}`
    return (h.match(/../g) ?? []).map((b) => String.fromCharCode(parseInt(b, 16))).join("")
  }
  try {
    if (felts.length === 1) return clean(text(felts[0]))
    // ByteArray: [number of 31-byte words, ...words, pending word, pending length]
    const n = Number(BigInt(felts[0]))
    if (!Number.isInteger(n) || felts.length !== n + 3) return undefined
    const words = felts.slice(1, 1 + n).map((w) => text(w, 31))
    const pendingLen = Number(BigInt(felts[felts.length - 1]))
    const pending = pendingLen > 0 ? text(felts[felts.length - 2], pendingLen) : ""
    return clean(words.join("") + pending)
  } catch {
    return undefined
  }
}

const clean = (s: string): string | undefined => {
  const t = s.replace(/\0/g, "").trim()
  return /^[\x20-\x7e]{1,24}$/.test(t) ? t : undefined
}

/** The token's `decimals()` answer, or undefined when it is not a sane number of decimals. */
export function parseDecimals(felts: string[]): number | undefined {
  try {
    const d = BigInt(felts[0])
    return d >= 0n && d <= 36n ? Number(d) : undefined
  } catch {
    return undefined
  }
}
