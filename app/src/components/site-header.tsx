import { NetworkMenu } from "@/components/network-menu"
import {
  CheckIcon,
  ChevronsUpDownIcon,
  CopyIcon,
  LogOutIcon,
  MoonIcon,
  RefreshCwIcon,
  SunIcon,
  WalletIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { PAGE_TITLES } from "@/components/app-sidebar"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { AgentSwitchMenu } from "@/components/typhoon/agent-switch"
import { isBnb } from "@/lib/network-choice"
import { type Page } from "@/lib/router"
import { networkName } from "@/lib/typhoon/deployments"
import { hex, short } from "@/lib/typhoon/format"
import { useTyphoon } from "@/lib/typhoon/store"

function ThemeToggle() {
  const { setTheme } = useTheme()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Switch between light and dark"
          onClick={() => setTheme(document.documentElement.classList.contains("dark") ? "light" : "dark")}
        >
          <SunIcon className="dark:hidden" />
          <MoonIcon className="hidden dark:block" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>
        Light or dark <kbd className="ml-1 font-sans opacity-60">D</kbd>
      </TooltipContent>
    </Tooltip>
  )
}

/** Pages that act on one agent: the header names it and lets the owner switch. */
const AGENT_PAGES: Page[] = ["guardrails", "funding", "positions", "spending", "trading", "history"]

const crumb = "truncate text-sm text-muted-foreground"
const sep = <span className="text-faint/70 select-none" aria-hidden>/</span>

/** Where the owner is: the page, and for an agent's pages, which agent (a switcher). */
function Breadcrumbs({ page }: { page: Page }) {
  const t = useTyphoon()
  const entry = t.session.vaults?.find((v) => v.index === t.session.vaultIndex)
  const withAgent = AGENT_PAGES.includes(page) && t.connected && !t.unsupportedNetwork && entry !== undefined
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2">
      {(withAgent || page === "vault") && (
        <>
          <a href="#/agents" className={`${crumb} hidden transition-colors hover:text-foreground sm:block`}>
            Agents
          </a>
          <span className="hidden sm:contents">{sep}</span>
        </>
      )}
      {withAgent && (
        <>
          <AgentSwitchMenu
            align="start"
            trigger={
              <Button
                variant="ghost"
                size="sm"
                className="-mx-1.5 h-8 min-w-0 gap-2 px-1.5 font-medium"
              >
                <AgentAvatar index={entry.index} avatar={entry.avatar} size="xs" />
                <span className="sr-only">Switch agent. Showing</span>
                <span className="max-w-[9rem] truncate sm:max-w-[14rem]">{entry.label}</span>
                <ChevronsUpDownIcon className="text-faint" data-icon="inline-end" />
              </Button>
            }
          />
          <span className="hidden sm:contents">{sep}</span>
        </>
      )}
      <span
        aria-current="page"
        className={withAgent ? "hidden truncate text-sm font-medium sm:block" : "truncate text-sm font-medium"}
      >
        {PAGE_TITLES[page]}
      </span>
    </nav>
  )
}

function WalletMenu() {
  const t = useTyphoon()
  if (!t.connected && t.restoring) {
    return (
      <Button size="sm" variant="outline" disabled>
        <Spinner data-icon="inline-start" />
        <span>Reconnecting…</span>
      </Button>
    )
  }
  if (!t.connected) {
    return (
      <Button size="sm" onClick={() => void t.connectWallet()} disabled={t.busy.connect}>
        {t.busy.connect ? <Spinner data-icon="inline-start" /> : <WalletIcon data-icon="inline-start" />}
        <span className="hidden sm:inline">Connect wallet</span>
        <span className="sm:hidden">Connect</span>
      </Button>
    )
  }
  const owner = t.session.owner!
  const wrong = t.unsupportedNetwork
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="gap-2 px-2.5">
          <span className={wrong ? "size-1.5 rounded-full bg-warning" : "size-1.5 rounded-full bg-success"} aria-hidden />
          <span className="sr-only">Your wallet</span>
          <span className="num hidden text-[0.8125rem] sm:inline" translate="no">{short(owner)}</span>
          <WalletIcon className="sm:hidden" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-1 py-2">
            <span className="text-xs font-normal text-muted-foreground">Connected wallet</span>
            <span className="font-mono text-xs leading-relaxed font-normal break-all">{hex(owner)}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => {
              void navigator.clipboard.writeText(hex(owner)).then(() => toast.success("Address copied"))
            }}
          >
            <CopyIcon />
            Copy address
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void t.connectWallet()}>
            <RefreshCwIcon />
            Reconnect
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void t.disconnectWallet()}>
            <LogOutIcon />
            Disconnect
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
          <CheckIcon className={wrong ? "size-3.5 text-warning" : "size-3.5 text-success"} />
          {wrong ? "Unsupported network" : networkName(t.settings.chainId)}
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function SiteHeader({ page }: { page: Page }) {
  const t = useTyphoon()
  // Only a Starknet wallet on another chain needs a wallet switch. Leaving BNB
  // uses the menu's URL navigation so the app loads the Starknet provider.
  const { chainId } = t.settings
  const otherChain = t.connected && !isBnb(chainId) && chainId !== "SN_MAIN" ? networkName(chainId) : undefined
  return <DashboardHeader breadcrumbs={<Breadcrumbs page={page} />} wallet={<WalletMenu />}
    network={<NetworkMenu otherChain={otherChain} onMainnet={otherChain ? () => void t.switchToMainnet() : undefined}
      dirty={t.session.draftDirty} locked={t.switching || Object.values(t.busy).some(Boolean)} />} />
}

export function DashboardHeader({breadcrumbs,network,wallet}: {
  breadcrumbs: React.ReactNode
  network: React.ReactNode
  wallet: React.ReactNode
}) {
  return (
    <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur-md supports-[backdrop-filter]:bg-background/70 sm:gap-3 sm:px-4 lg:px-6">
      <SidebarTrigger className="-ml-0.5 shrink-0" />
      <span className="h-4 w-px shrink-0 bg-border" aria-hidden />
      {breadcrumbs}
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {network}
        <ThemeToggle />
        {wallet}
      </div>
    </header>
  )
}
