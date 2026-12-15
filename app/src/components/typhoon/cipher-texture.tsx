import { cn } from "@/lib/utils"

// Deterministic pseudo-random hex so the texture is stable between renders.
function hexStream(seed: number, n: number): string {
  let x = seed || 1
  let out = ""
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out += "0123456789abcdef"[(x >>> 16) & 15]
  }
  return out
}

/** A field of ciphertext-like hex, fading out — Typhoon's "only ciphertext goes on-chain" visual. */
export function CipherTexture({ seed = 7, rows = 9, className }: { seed?: number; rows?: number; className?: string }) {
  const lines = Array.from({ length: rows }, (_, r) => hexStream(seed * 31 + r, 96).replace(/(.{8})/g, "$1 "))
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none overflow-hidden font-mono text-[13px] leading-5 tracking-wider break-all text-steel/30 select-none",
        "[mask-image:linear-gradient(to_right,transparent,#000_30%,#000_70%,transparent)]",
        className,
      )}
    >
      {/* Drawn from an attribute so it is pure decoration: never read, selected or translated. */}
      {lines.map((l, i) => (
        <div key={i} data-hex={l} className="truncate before:content-[attr(data-hex)]" />
      ))}
    </div>
  )
}
