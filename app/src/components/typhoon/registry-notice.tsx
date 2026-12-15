import { CalendarClockIcon, OctagonPauseIcon, type LucideIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { hrefOf } from "@/lib/router"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"
import { IconTile } from "./layout"

function Banner({
  tone,
  icon,
  title,
  children,
  action,
}: {
  tone: "warning" | "danger"
  icon: LucideIcon
  title: React.ReactNode
  children: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-xl border px-4 py-3.5 sm:flex-row sm:items-center sm:gap-4",
        tone === "danger" ? "border-destructive/25 bg-destructive/[0.06]" : "border-warning/25 bg-warning/[0.06]"
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <IconTile icon={icon} tone={tone} className="mt-0.5" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm font-semibold">{title}</p>
          <p className="max-w-[78ch] text-[0.8125rem] leading-relaxed text-foreground/75">{children}</p>
        </div>
      </div>
      {action && <div className="shrink-0 pl-[3.125rem] sm:pl-0">{action}</div>}
    </div>
  )
}

/**
 * What Typhoon's operator has announced, on every page: a scheduled update of Typhoon's contract
 * (announced ahead, so an owner who would rather wait can pause their agent first) and a stop of
 * every agent's payments. Neither ever touches the owner's own access to their funds.
 */
export function RegistryNotice() {
  const { session, connected } = useTyphoon()
  const state = session.registryState
  if (!state || (!state.agentsPaused && !state.pendingUpgrade)) return null
  const at = state.pendingUpgrade ? new Date(Number(state.pendingUpgrade.readyAt) * 1000) : undefined
  return (
    <section role="status" aria-label="Announcements from Typhoon" className="mb-6 flex flex-col gap-3">
      {state.agentsPaused && (
        <Banner tone="danger" icon={OctagonPauseIcon} title="Typhoon has paused all agent payments">
          No agent can send anything until this is lifted. You can still move your own funds at any time.
        </Banner>
      )}
      {at && (
        <Banner
          tone="warning"
          icon={CalendarClockIcon}
          title={
            <>
              Typhoon update scheduled for{" "}
              <time dateTime={at.toISOString()}>
                {at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </time>
            </>
          }
          action={
            connected && (
              <Button variant="outline" size="sm" asChild>
                <a href={hrefOf("agents")}>
                  Review agents
                </a>
              </Button>
            )
          }
        >
          Updates are announced ahead so you can decide. If you’d rather wait and see, pause your agents
          before then and resume them whenever you like. Moving your own funds never depends on Typhoon.
        </Banner>
      )}
    </section>
  )
}
