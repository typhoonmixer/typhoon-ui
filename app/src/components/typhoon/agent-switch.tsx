import { PlusIcon, UsersIcon } from "lucide-react"
import * as React from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { agentStatus } from "@/lib/agents"
import { navigate } from "@/lib/router"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"
import { AgentAvatar } from "./agent-avatar"

/** Switches the agent every page shows; resolves false if the owner kept the current one. */
type SwitchAgent = (index: number) => Promise<boolean>

const Ctx = React.createContext<SwitchAgent | undefined>(undefined)

/**
 * Every way of switching agents goes through here: switching drops the guardrails draft (it belongs
 * to the agent shown), so unsaved guardrail edits are confirmed before they are discarded.
 */
export function AgentSwitchProvider({ children }: { children: React.ReactNode }) {
  const t = useTyphoon()
  const [ask, setAsk] = React.useState<
    { index: number; resolve: (ok: boolean) => void } | undefined
  >()
  const switchTo: SwitchAgent = async (index) => {
    if (index === t.session.vaultIndex && t.session.vault !== undefined) {
      t.setCreatingVault(false)
      return true
    }
    if (!t.session.draftDirty) {
      await t.selectVault(index)
      return true
    }
    return new Promise<boolean>((resolve) => setAsk({ index, resolve }))
  }
  // Closing or reloading the tab would lose unsaved guardrail edits too: the browser asks first.
  const dirty = Boolean(t.session.draftDirty)
  React.useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = "" // older browsers show the prompt only when this is set
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  const target = t.session.vaults?.find((v) => v.index === ask?.index)
  const close = (ok: boolean) => {
    const a = ask
    setAsk(undefined)
    if (!a) return
    if (ok) void t.selectVault(a.index).then(() => a.resolve(true))
    else a.resolve(false)
  }
  return (
    <Ctx.Provider value={switchTo}>
      {children}
      <AlertDialog open={ask !== undefined} onOpenChange={(o) => !o && close(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard your guardrail changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You changed {t.vaultLabel}’s guardrails without saving them.
              If you switch to {target?.label ?? "another agent"} now, those
              changes are lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay on {t.vaultLabel}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => close(true)}>
              Discard and switch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Ctx.Provider>
  )
}

export function useSwitchAgent(): SwitchAgent {
  const ctx = React.useContext(Ctx)
  if (!ctx) throw new Error("useSwitchAgent must be used inside <AgentSwitchProvider>")
  return ctx
}

/** Opens the "add another agent" form. */
export function addAgent(t: ReturnType<typeof useTyphoon>): void {
  if (t.session.vaults?.length) t.setCreatingVault(true)
  navigate("vault")
}

/** The owner's agents as a menu: pick the one every page shows, see them all, or add one. */
export function AgentSwitchMenu({
  trigger,
  align = "end",
}: {
  trigger: React.ReactNode
  align?: "start" | "end"
}) {
  const t = useTyphoon()
  const switchTo = useSwitchAgent()
  const vaults = t.session.vaults ?? []
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-72">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Your agents
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={String(t.session.vaultIndex ?? 0)}
          onValueChange={(v) => void switchTo(Number(v))}
        >
          {vaults.map((v) => {
            const st = agentStatus(v)
            return (
              <DropdownMenuRadioItem key={v.index} value={String(v.index)} className="py-1.5">
                <span className="flex min-w-0 flex-1 items-center gap-2.5">
                  <AgentAvatar index={v.index} avatar={v.avatar} size="sm" />
                  <span className="min-w-0 flex-1 truncate">{v.label}</span>
                  <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                    <span
                      className={cn("size-1.5 rounded-full", st.variant === "success" ? "bg-success" : "bg-warning")}
                      aria-hidden
                    />
                    {st.word}
                  </span>
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => navigate("agents")}>
          <UsersIcon />
          See all agents
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => addAgent(t)}>
          <PlusIcon />
          Add another agent
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
