import { BotIcon, Clock3Icon, EllipsisIcon, HouseIcon, ShieldCheckIcon } from "lucide-react"

import { useSidebar } from "@/components/ui/sidebar"
import { hrefOf, type Page } from "@/lib/router"
import { cn } from "@/lib/utils"

const shortcuts = [
  { page: "overview", label: "Home", icon: HouseIcon },
  { page: "agents", label: "Agents", icon: BotIcon },
  { page: "guardrails", label: "Guardrails", icon: ShieldCheckIcon },
  { page: "history", label: "History", icon: Clock3Icon },
] as const

export function MobileNav({ current }: { current: Page }) {
  const { setOpenMobile, openMobile } = useSidebar()
  if (current === "approve") return null
  const active = current === "vault" ? "agents" : current
  const item = "flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 text-[0.6875rem] font-medium text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
  return (
    <nav aria-label="Quick navigation" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden">
      {shortcuts.map(({ page, label, icon: Icon }) => (
        <a key={page} href={hrefOf(page)} aria-current={active === page ? "page" : undefined}
          className={cn(item, active === page && "bg-signal/5 font-semibold text-signal")}>
          <Icon className="size-5" aria-hidden />{label}
        </a>
      ))}
      <button type="button" aria-expanded={openMobile} aria-haspopup="dialog" onClick={() => setOpenMobile(true)}
        className={cn(item, !shortcuts.some((s) => s.page === active) && "text-signal")}>
        <EllipsisIcon className="size-5" aria-hidden />More
      </button>
    </nav>
  )
}
