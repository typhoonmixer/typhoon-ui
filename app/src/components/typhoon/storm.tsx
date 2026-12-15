import { cn } from "@/lib/utils"

/**
 * The official Typhoon logo, always on a light field (its navy arms disappear on navy). Light theme:
 * the swirl as it is. Dark theme: the swirl on a flat mist tile, like an app icon. Decorative: the
 * name beside it (or the surrounding link's label) says "Typhoon".
 */
export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("relative inline-flex size-6 shrink-0", className)} aria-hidden>
      <img src={import.meta.env.BASE_URL + "logo.png"} alt="" width={512} height={512} className="size-full object-contain dark:hidden" draggable={false} />
      <span className="hidden size-full items-center justify-center rounded-[30%] bg-[#e9eef3] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.6),0_1px_2px_rgb(0_0_0/0.4)] dark:flex">
        <img src={import.meta.env.BASE_URL + "logo.png"} alt="" width={512} height={512} className="size-[84%] object-contain" draggable={false} />
      </span>
    </span>
  )
}

/** A point on a circle around (60, 60), angle in degrees clockwise from 12 o'clock. */
function polar(r: number, deg: number): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180
  return [60 + r * Math.cos(a), 60 + r * Math.sin(a)]
}

function arc(r: number, from: number, to: number): string {
  const [x1, y1] = polar(r, from)
  const [x2, y2] = polar(r, to)
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`
}

const DIAL_TONES = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
  muted: "text-steel",
} as const

/**
 * The agent's state as an instrument: the logo's three spiral arms around a calm eye that holds the
 * state's icon. The arms always turn: briskly while the agent can pay (`live`), slower otherwise. Decorative: the words beside it carry the state.
 */
export function StatusDial({
  tone = "muted",
  live = false,
  className,
  children,
}: {
  tone?: keyof typeof DIAL_TONES
  live?: boolean
  className?: string
  children?: React.ReactNode
}) {
  const ticks = Array.from({ length: 60 }, (_, i) => i)
  const spin = { transformOrigin: "60px 60px", transformBox: "view-box" } as const
  return (
    <div className={cn("relative aspect-square size-28 shrink-0", DIAL_TONES[tone], className)}>
      <svg viewBox="0 0 120 120" className="absolute inset-0 size-full" aria-hidden="true">
        <g stroke="currentColor" className="text-steel">
          {ticks.map((i) => (
            <line
              key={i}
              x1="60"
              y1={i % 5 === 0 ? 2 : 3.5}
              x2="60"
              y2="6.5"
              strokeWidth={i % 5 === 0 ? 1.2 : 0.8}
              opacity={i % 5 === 0 ? 0.55 : 0.25}
              transform={`rotate(${i * 6} 60 60)`}
            />
          ))}
        </g>
        <circle cx="60" cy="60" r="47" fill="none" stroke="currentColor" strokeWidth="3.5" opacity=".1" />
        <g className={live ? "animate-storm" : "animate-storm-idle"} style={spin} fill="none" stroke="currentColor" strokeLinecap="round">
          {[0, 120, 240].map((a) => (
            <path key={a} d={arc(47, a + 8, a + 104)} strokeWidth="3.5" />
          ))}
        </g>
        <g className={live ? "animate-storm-rev" : "animate-storm-rev-idle"} style={spin} fill="none" stroke="currentColor" strokeLinecap="round" opacity=".45">
          {[60, 180, 300].map((a) => (
            <path key={a} d={arc(37, a, a + 62)} strokeWidth="2" />
          ))}
        </g>
        <circle cx="60" cy="60" r="27" className="fill-card" stroke="currentColor" strokeOpacity=".25" strokeWidth="1" />
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  )
}
