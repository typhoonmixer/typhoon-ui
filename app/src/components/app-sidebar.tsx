import {
  BookOpenIcon,
  BotIcon,
  CandlestickChartIcon,
  CoinsIcon,
  CreditCardIcon,
  LayersIcon,
  HistoryIcon,
  LayoutGridIcon,
  type LucideIcon,
  ShieldCheckIcon,
} from "lucide-react"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { Logo } from "@/components/typhoon/storm"
import { agentStatus } from "@/lib/agents"
import type { Page } from "@/lib/router"
import { networkName } from "@/lib/typhoon/deployments"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

export const NAV: {
  page: Page
  comingSoon?: boolean
  title: string
  icon: LucideIcon
  /** console: about all agents; agent: about the selected one; developers: for the agent itself. */
  group: "console" | "agent" | "developers"
}[] = [
  { page: "overview", title: "Overview", icon: LayoutGridIcon, group: "console" },
  { page: "agents", title: "Agents", icon: BotIcon, group: "console" },
  { page: "guardrails", title: "Guardrails", icon: ShieldCheckIcon, group: "agent" },
  { page: "funding", title: "Funding", icon: CoinsIcon, group: "agent" },
  { page: "history", title: "History", icon: HistoryIcon, group: "agent" },
  { page: "positions", title: "DeFi positions", icon: LayersIcon, group: "agent" },
  { page: "spending", title: "Real-world spending", icon: CreditCardIcon, group: "agent" },
  { page: "trading", title: "Trading", icon: CandlestickChartIcon, group: "agent" },
  { page: "developer", title: "Agent setup", icon: BookOpenIcon, group: "developers" },
]

/** Page titles for the header, including pages the sidebar doesn't list. */
export const PAGE_TITLES: Record<Page, string> = {
  overview: "Overview",
  agents: "Agents",
  vault: "Add an agent",
  guardrails: "Guardrails",
  funding: "Funding",
  history: "History",
  positions: "DeFi positions",
  spending: "Real-world spending",
  trading: "Trading",
  developer: "Agent setup",
  approve: "Approve a purchase",
}

function NavGroup({
  label,
  items,
  current,
  count,
  needsRules,
}: {
  label?: React.ReactNode
  count?: number
  needsRules?: boolean
  items: typeof NAV
  current: Page
}) {
  const { setOpenMobile } = useSidebar()
  return (
    <SidebarGroup className="py-1.5">
      {label && (
        <SidebarGroupLabel className="h-7 gap-2 px-2 text-xs font-medium text-faint">{label}</SidebarGroupLabel>
      )}
      <SidebarGroupContent>
        <SidebarMenu className="gap-1">
          {items.map((item) => {
            if (item.comingSoon) return (
              <SidebarMenuItem key={item.page}>
                <SidebarMenuButton disabled tooltip={item.title + " · Coming soon"} className="h-12 gap-3 px-3 disabled:opacity-70">
                  <item.icon aria-hidden />
                  <span className="flex flex-col text-left"><span>{item.title}</span><span className="text-xs text-muted-foreground">Coming soon</span></span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            )
            const active = current === item.page || (item.page === "agents" && current === "vault")
            return (
              <SidebarMenuItem key={item.page}>
                <SidebarMenuButton
                  asChild
                  isActive={active}
                  tooltip={item.title}
                  className="h-11 gap-3 rounded-lg px-3 font-medium text-sidebar-foreground transition-colors md:h-10 data-[active=true]:bg-signal/10 data-[active=true]:font-semibold data-[active=true]:text-signal [&>svg]:text-faint data-[active=true]:[&>svg]:text-signal"
                >
                  <a
                    href={`#/${item.page}`}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setOpenMobile(false)}
                  >
                    <item.icon aria-hidden />
                    <span>{item.title}</span>
                  </a>
                </SidebarMenuButton>
                {item.page === "agents" && count !== undefined && count > 0 && (
                  <SidebarMenuBadge className="num text-xs font-normal text-faint">{count}</SidebarMenuBadge>
                )}
                {item.page === "guardrails" && needsRules && (
                  <SidebarMenuBadge>
                    <span className="size-1.5 rounded-full bg-signal" aria-hidden />
                    <span className="sr-only">Needs your attention</span>
                  </SidebarMenuBadge>
                )}
              </SidebarMenuItem>
            )
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

/** The agent the Guardrails and Funding pages act on, as their group's label. */
function AgentGroupLabel() {
  const t = useTyphoon()
  const entry = t.session.vaults?.find((v) => v.index === t.session.vaultIndex)
  if (!t.connected || !entry || t.session.vault === undefined) return <>Selected agent</>
  const ok = agentStatus(entry).variant === "success"
  return (
    <>
      <AgentAvatar index={entry.index} avatar={entry.avatar} size="xs" />
      <span className="truncate text-sidebar-foreground">{entry.label}</span>
      <span
        role="img"
        className={cn("ml-auto size-1.5 shrink-0 rounded-full", ok ? "bg-success" : "bg-warning")}
        aria-label={agentStatus(entry).word}
      />
    </>
  )
}

function NetworkLine() {
  const t = useTyphoon()
  const name = networkName(t.settings.chainId)
  const test = name.includes("(test network)")
  const ok = t.connected && !t.unsupportedNetwork
  const label = !t.connected ? "Not connected" : t.unsupportedNetwork ? "Wrong network" : name.replace(" (test network)", "")
  return (
    <div className="px-2 pb-1 group-data-[collapsible=icon]:hidden">
      <div className="flex items-center gap-2 text-xs">
        <span className="relative flex size-2 shrink-0" aria-hidden>
          {ok && (
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-30 motion-reduce:hidden" />
          )}
          <span className={cn("relative size-2 rounded-full", ok ? "bg-success" : "bg-warning")} />
        </span>
        <span className="truncate font-medium text-sidebar-accent-foreground">{label}</span>
        {ok && test && (
          <span className="ml-auto shrink-0 rounded-sm border border-sidebar-border px-1.5 py-px text-[0.6875rem] text-faint">
            Test network
          </span>
        )}
      </div>
    </div>
  )
}

/** What BNB Chain testnet doesn’t have yet: shown in the sidebar as "Coming soon". */
export const BNB_SOON: readonly Page[] = ["positions", "spending", "trading"]

export function AppSidebar({ current }: { current: Page }) {
  const t = useTyphoon()
  const items = isBnb(t.settings.chainId) ? NAV.map((n) => ({ ...n, comingSoon: BNB_SOON.includes(n.page) })) : NAV
  return <DashboardSidebar current={current} items={items} agent={<AgentGroupLabel />} network={<NetworkLine />}
    count={t.connected ? t.session.vaults?.length : undefined}
    needsRules={t.connected && t.session.vault !== undefined && !t.session.version} />
}

export function DashboardSidebar({current,items,agent,network,count,needsRules}: {
  current: Page
  items: typeof NAV
  agent: React.ReactNode
  network: React.ReactNode
  count?: number
  needsRules?: boolean
}) {
  const { setOpenMobile } = useSidebar()
  return (
    <Sidebar collapsible="icon" variant="sidebar" aria-label="Sidebar">
      <SidebarHeader className="h-14 justify-center border-b border-sidebar-border px-3">
        <a
          href="#/overview"
          aria-label="Typhoon overview"
          onClick={() => setOpenMobile(false)}
          className="flex items-center gap-2.5 rounded-md px-1 text-sidebar-accent-foreground outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
        >
          <Logo className="size-7" />
          <span className="heading text-[1.0625rem] leading-none group-data-[collapsible=icon]:hidden">Typhoon</span>
        </a>
      </SidebarHeader>
      <SidebarContent className="gap-3 px-1 pt-3 group-data-[collapsible=icon]:px-0" role="navigation" aria-label="Main">
        <NavGroup count={count} items={items.filter((n) => n.group === "console")} current={current} />
        <NavGroup
          label={agent} needsRules={needsRules}
          items={items.filter((n) => n.group === "agent")}
          current={current}
        />
        <NavGroup label="Setup" items={items.filter((n) => n.group === "developers")} current={current} />
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border py-3">
        {network}
      </SidebarFooter>
    </Sidebar>
  )
}
