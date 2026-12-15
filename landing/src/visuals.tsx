import { useEffect, useState, type ReactNode } from "react"
import { prefersReducedMotion, useInView } from "./motion"

export function Logo({ className = "size-7" }: { className?: string }) {
  return (
    <span className={"inline-flex shrink-0 items-center justify-center rounded-[30%] bg-[#e9eef3] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.6),0_1px_2px_rgb(0_0_0/0.4)] " + className} aria-hidden="true">
      <img src="/logo.png" alt="" width={512} height={512} className="size-[84%] object-contain" draggable={false} />
    </span>
  )
}

function polar(r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180
  return [60 + r * Math.cos(a), 60 + r * Math.sin(a)]
}
function arc(r: number, from: number, to: number): string {
  const [x1, y1] = polar(r, from)
  const [x2, y2] = polar(r, to)
  return "M" + x1.toFixed(2) + " " + y1.toFixed(2) + "A" + r + " " + r + " 0 " + (to - from > 180 ? 1 : 0) + " 1 " + x2.toFixed(2) + " " + y2.toFixed(2)
}

/** Typhoon's storm dial: the logo's three arms turning around a calm eye. Decorative. */
export function StormDial({ className = "size-28", tone = "text-success", children }: { className?: string; tone?: string; children?: ReactNode }) {
  const spin = { transformOrigin: "60px 60px", transformBox: "view-box" } as const
  return (
    <div className={"relative aspect-square shrink-0 " + tone + " " + className}>
      <svg viewBox="0 0 120 120" className="absolute inset-0 size-full" aria-hidden="true">
        <g stroke="currentColor" className="text-steel">
          {Array.from({ length: 60 }, (_, i) => (
            <line key={i} x1="60" y1={i % 5 === 0 ? 2 : 3.5} x2="60" y2="6.5" strokeWidth={i % 5 === 0 ? 1.2 : 0.8} opacity={i % 5 === 0 ? 0.55 : 0.25} transform={"rotate(" + i * 6 + " 60 60)"} />
          ))}
        </g>
        <circle cx="60" cy="60" r="47" fill="none" stroke="currentColor" strokeWidth="3.5" opacity=".1" />
        <g className="animate-storm" style={spin} fill="none" stroke="currentColor" strokeLinecap="round">
          {[0, 120, 240].map((a) => <path key={a} d={arc(47, a + 8, a + 104)} strokeWidth="3.5" />)}
        </g>
        <g className="animate-storm-rev" style={spin} fill="none" stroke="currentColor" strokeLinecap="round" opacity=".45">
          {[60, 180, 300].map((a) => <path key={a} d={arc(37, a, a + 62)} strokeWidth="2" />)}
        </g>
        <circle cx="60" cy="60" r="27" fill="var(--color-deck)" stroke="currentColor" strokeOpacity=".25" strokeWidth="1" />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  )
}

/** Big faint storm arms used as a background ornament. */
export function StormBackdrop({ className = "" }: { className?: string }) {
  const spin = { transformOrigin: "60px 60px", transformBox: "view-box" } as const
  return (
    <svg viewBox="0 0 120 120" className={"pointer-events-none " + className} aria-hidden="true">
      <g className="animate-storm-slow" style={spin} fill="none" stroke="currentColor" strokeLinecap="round">
        {[0, 120, 240].map((a) => <path key={a} d={arc(56, a + 6, a + 100)} strokeWidth="0.6" />)}
        {[40, 160, 280].map((a) => <path key={a} d={arc(44, a, a + 80)} strokeWidth="0.45" opacity=".7" />)}
        {[80, 200, 320].map((a) => <path key={a} d={arc(32, a, a + 70)} strokeWidth="0.35" opacity=".5" />)}
      </g>
    </svg>
  )
}

function hexStream(seed: number, n: number): string {
  let x = seed || 1
  let out = ""
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    out += "0123456789abcdef"[(x >>> 16) & 15]
  }
  return out
}

const fmt = (s: string) => s.replace(/(.{8})/g, "$1 ")
const HEX = "0123456789abcdef"

/** Ciphertext-like hex: what the public sees. Decorative. With "live", the characters keep shifting and a new row
 *  slides in every time "pulse" changes (a new private payment). */
export function CipherTexture({ seed = 7, rows = 6, className = "", live = false, pulse = 0 }: { seed?: number; rows?: number; className?: string; live?: boolean; pulse?: number }) {
  const [lines, setLines] = useState(() => Array.from({ length: rows }, (_, r) => fmt(hexStream(seed * 31 + r, 96))))
  const [ref, inView] = useInView<HTMLDivElement>()
  useEffect(() => {
    if (!live || !inView || prefersReducedMotion()) return
    const id = window.setInterval(() => {
      setLines((ls) => ls.map((l) => {
        const a = l.split("")
        for (let k = 0; k < 4; k++) {
          const i = Math.floor(Math.random() * a.length)
          if (a[i] !== " ") a[i] = HEX[Math.floor(Math.random() * 16)]
        }
        return a.join("")
      }))
    }, 120)
    return () => window.clearInterval(id)
  }, [live, inView])
  useEffect(() => {
    if (!pulse) return
    setLines((ls) => [fmt(hexStream(seed * 97 + pulse * 13, 96)), ...ls.slice(0, -1)])
  }, [pulse, seed])
  return (
    <div ref={ref} aria-hidden="true" className={"pointer-events-none overflow-hidden font-mono text-[12px] leading-5 tracking-wider text-steel/45 select-none [mask-image:linear-gradient(to_right,transparent,#000_20%,#000_80%,transparent)] " + className}>
      {lines.map((l, i) => (
        <div key={i === 0 && pulse ? "p" + pulse : "r" + i} className={"truncate " + (i === 0 && pulse ? "feed-in text-steel" : "")}>{l}</div>
      ))}
    </div>
  )
}

export function Github({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true"><path d="M12 .5C5.73.5.75 5.48.75 11.75c0 4.97 3.22 9.18 7.69 10.67.56.1.77-.24.77-.54v-1.9c-3.13.68-3.79-1.51-3.79-1.51-.51-1.3-1.25-1.65-1.25-1.65-1.02-.7.08-.69.08-.69 1.13.08 1.72 1.16 1.72 1.16 1 1.72 2.63 1.22 3.27.93.1-.73.39-1.22.71-1.5-2.5-.28-5.13-1.25-5.13-5.57 0-1.23.44-2.24 1.16-3.03-.12-.28-.5-1.43.11-2.98 0 0 .95-.3 3.1 1.16a10.8 10.8 0 0 1 5.64 0c2.15-1.46 3.1-1.16 3.1-1.16.61 1.55.23 2.7.11 2.98.72.79 1.16 1.8 1.16 3.03 0 4.33-2.64 5.28-5.15 5.56.4.35.76 1.03.76 2.08v3.08c0 .3.2.65.78.54a11.26 11.26 0 0 0 7.68-10.67C23.25 5.48 18.27.5 12 .5Z"/></svg>
  )
}

export function Linkedin({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true"><path d="M20.45 20.45h-3.56v-5.57c0-1.33-.02-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28ZM5.34 7.43a2.06 2.06 0 1 1 0-4.13 2.06 2.06 0 0 1 0 4.13ZM7.12 20.45H3.56V9h3.56v11.45ZM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0Z"/></svg>
  )
}


export function XLogo({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.45-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117L17.083 19.77Z"/></svg>
  )
}
