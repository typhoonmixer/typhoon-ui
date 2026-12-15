import { cn } from "@/lib/utils"

/** Two characters for an agent: its initials ("Research agent" → "RA", "Agent 1" → "A1"). */
export function initials(label: string): string {
  const words = label.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return "?"
  const first = (w: string) => Array.from(w)[0] ?? ""
  if (words.length === 1) return Array.from(words[0]).slice(0, 2).join("").toUpperCase()
  return (first(words[0]) + first(words[1])).toUpperCase()
}

const SIZES = {
  xs: "size-5 rounded-[6px] text-[0.5625rem]",
  sm: "size-6 rounded-[7px] text-[0.625rem]",
  md: "size-8 rounded-[9px] text-[0.6875rem]",
  lg: "size-10 rounded-[11px] text-[0.8125rem]",
  xl: "size-12 rounded-[13px] text-[0.9375rem]",
} as const

/**
 * An agent's mark: its initials on a quiet tint that stays the same for that agent everywhere
 * (sidebar, switcher, lists), so the owner can tell agents apart at a glance.
 */
export function AgentAvatar({
  index,
  label,
  size = "md",
  className,
}: {
  index: number
  label: string
  size?: keyof typeof SIZES
  className?: string
}) {
  return (
    <span
      aria-hidden
      style={{ "--av": `var(--avatar-${(index % 6) + 1})` } as React.CSSProperties}
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-[color-mix(in_oklab,var(--av)_15%,transparent)] font-semibold tracking-wide text-(--av) ring-1 ring-[color-mix(in_oklab,var(--av)_30%,transparent)] select-none ring-inset [font-stretch:108%]",
        SIZES[size],
        className
      )}
    >
      {initials(label)}
    </span>
  )
}
