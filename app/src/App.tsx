import { AppSidebar, BNB_SOON, PAGE_TITLES } from "@/components/app-sidebar"
import { PageHeader, Section } from "@/components/typhoon/layout"
import { Badge } from "@/components/ui/badge"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import { MobileNav } from "@/components/mobile-nav"
import { HistoryPage } from "@/pages/agent-history"
import { SiteHeader } from "@/components/site-header"
import { AgentSwitchProvider } from "@/components/typhoon/agent-switch"
import { RegistryNotice } from "@/components/typhoon/registry-notice"
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar"
import { type Page, usePage } from "@/lib/router"
import { AgentsPage } from "@/pages/agents"
import { ApprovePage } from "@/pages/approve"
import { DeveloperPage } from "@/pages/developer"
import { FundingPage } from "@/pages/funding"
import { GuardrailsPage } from "@/pages/guardrails"
import { OverviewPage } from "@/pages/overview"
import { PositionsPage } from "@/pages/positions"
import { SpendingPage } from "@/pages/spending"
import { TradingPage } from "@/pages/trading"
import { VaultPage } from "@/pages/vault"

/**
 * The sidebar starts as the owner last left it. The first time, it starts open on wide screens and
 * as a slim icon rail on tablets, so the page keeps its width.
 */
function sidebarStartsOpen(): boolean {
  const saved = /(?:^|; )sidebar_state=(true|false)/.exec(document.cookie)?.[1]
  if (saved) return saved === "true"
  return window.matchMedia("(min-width: 1024px)").matches
}

const PAGES: Record<Page, () => React.ReactNode> = {
  overview: OverviewPage,
  agents: AgentsPage,
  vault: VaultPage,
  guardrails: GuardrailsPage,
  funding: FundingPage,
  history: HistoryPage,
  positions: PositionsPage,
  spending: SpendingPage,
  trading: TradingPage,
  developer: DeveloperPage,
  approve: ApprovePage,
}

/** A page BNB Chain testnet doesn't have yet, in the same frame as the others. */
function ComingSoon({ page }: { page: Page }) {
  return (
    <div className="flex flex-col">
      <PageHeader title={PAGE_TITLES[page]} actions={<Badge variant="secondary">Coming soon</Badge>} />
      <Section title="Coming soon on BNB Chain">
        <p className="text-sm text-muted-foreground">
          Your agent can already send private WBNB payments within its guardrails. This part of Typhoon comes to BNB Chain next.
        </p>
      </Section>
    </div>
  )
}

export function App() {
  const page = usePage()
  const t = useTyphoon()
  const soon = isBnb(t.settings.chainId) && (BNB_SOON.includes(page) || page === "approve")
  const Current = PAGES[page]
  return (
    <AgentSwitchProvider>
      <Dashboard page={page} sidebar={<AppSidebar current={page} />} header={<SiteHeader page={page} />}>
        <RegistryNotice />
        {soon ? <ComingSoon page={page} /> : <Current />}
      </Dashboard>
    </AgentSwitchProvider>
  )
}

export function Dashboard({ page, sidebar, header, children }: {
  page: Page
  sidebar: React.ReactNode
  header: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      {/* The hash is the router's: move focus to the page instead of following the link. */}
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault()
          document.getElementById("main")?.focus()
        }}
        className="sr-only z-50 rounded-md bg-card px-3 py-2 text-sm font-medium shadow-lg ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <SidebarProvider defaultOpen={sidebarStartsOpen()}>
        {sidebar}
        <SidebarInset className="min-w-0">
          {header}
          <main
            key={page}
            id="main"
            tabIndex={-1}
            className="animate-rise outline-none @container/main mx-auto flex w-full max-w-6xl flex-1 flex-col overflow-x-clip px-4 py-5 sm:px-6 lg:px-9 lg:py-8"
          >
            {children}
          </main>
          <MobileNav current={page} />
        </SidebarInset>
      </SidebarProvider>
    </>
  )
}
