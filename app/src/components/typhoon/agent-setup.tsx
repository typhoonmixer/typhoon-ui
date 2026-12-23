import { CircleCheckIcon, Clock3Icon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react"
import * as React from "react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { Panel } from "@/components/typhoon/layout"
import { type Phases, ProgressSteps } from "@/components/typhoon/progress-steps"
import { navigate } from "@/lib/router"
import type { FundStep } from "@/lib/typhoon/fund"
import { useTyphoon } from "@/lib/typhoon/store"

/*
 * Creating an agent is one click (store.tsx `createVault`): its account and its access key. The
 * agent then turns on its private payments by itself the first time it runs; the app only shows
 * whether they are on.
 */

/** What the owner sees while an agent is created, and which steps belong to each phase. */
export const CREATE_PHASES: Phases = [
  ["Confirm it’s you", ["wallet-keys"]],
  ["Create the agent", ["preparing", "wallet-fee", "wallet-send", "sending", "settling-in", "wallet-sign", "proving", "finishing"]],
  ["Ready", ["done"]],
]

/** One plain sentence for each step of creating `name`. */
export function createStepText(s: FundStep, name: string): string {
  switch (s.step) {
    case "wallet-keys":
      return "Confirm in your wallet that it’s you…"
    case "wallet-fee":
      return `Approve the ${s.amount} fee for ${name} in your wallet…`
    case "wallet-send":
      return `Approve creating ${name} in your wallet…`
    case "sending":
      return `Creating ${name}…`
    case "done":
      return `${name} is ready.`
    default:
      return `Getting ${name} ready…`
  }
}

/** The create page while an agent is being created, or when creating it failed after its account. */
export function CreationPanel() {
  const t = useTyphoon()
  const c = t.creation
  if (!c || c.state === "done" || (c.state === "error" && !c.created)) return null
  const name = c.agent
  const open = () => {
    t.clearCreation()
    t.setCreatingVault(false)
    navigate("agents")
  }
  return (
    <Panel className="flex flex-col gap-6 p-5 sm:p-7" data-testid="create-progress">
      <div className="flex items-center gap-4">
        <AgentAvatar index={c.index} avatar={c.avatar} size="xl" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 className="heading truncate text-[1.25rem] leading-7">
            {c.state === "running" ? `Setting up ${name}` : `${name} is created`}
          </h2>
          <p className="text-sm text-muted-foreground">
            {c.state === "running"
              ? "Usually done in under a minute. Keep this page open."
              : `${name} turns on private payments by itself the first time it runs.`}
          </p>
        </div>
      </div>
      {c.state === "running" ? (
        <div role="status" aria-live="polite">
          <ProgressSteps step={c.step} phases={CREATE_PHASES} text={createStepText(c.step, name)} />
        </div>
      ) : (
        <>
          <Alert variant="warning">
            <TriangleAlertIcon />
            <AlertDescription>{c.message}</AlertDescription>
          </Alert>
          <div className="flex justify-end border-t pt-5">
            <Button onClick={open}>Go to {name}</Button>
          </div>
        </>
      )}
    </Panel>
  )
}

/**
 * On the selected agent: its creation still running (in this tab), a status card while it hasn't
 * turned on its private payments yet (it does so itself, the first time it runs), or a warning
 * when they were set up with another key.
 */
export function AgentSetupNotice() {
  const t = useTyphoon()
  const s = t.session
  const name = t.vaultLabel
  const c = t.creation
  const [checking, setChecking] = React.useState(false)
  const check = async () => {
    setChecking(true)
    try {
      await t.refresh()
    } finally {
      setChecking(false)
    }
  }

  if (c?.state === "running" && c.vault !== undefined && c.vault === s.vault)
    return (
      <Panel className="flex flex-col gap-4 p-5 sm:p-6" role="status" aria-live="polite" data-testid="setup-running">
        <h3 className="text-[0.9375rem] leading-6 font-semibold">Setting up {name}</h3>
        <ProgressSteps step={c.step} phases={CREATE_PHASES} text={createStepText(c.step, name)} />
      </Panel>
    )

  const key = s.poolPublicKey
  if (key === undefined) return null
  if (key !== 0n && key === s.info?.viewingPublicKey) return null
  if (key !== 0n)
    return (
      <Alert variant="destructive">
        <TriangleAlertIcon />
        <AlertDescription>
          <span>
            <strong className="font-semibold">Don’t send money to {name} yet.</strong> Its private payments were set up
            with a different key than the one {name} has, so it might not be able to spend it. See the{" "}
            <a href={import.meta.env.BASE_URL + "docs/VAULT.md"} target="_blank" rel="noreferrer" className="underline underline-offset-4">
              technical guide
            </a>
            .
          </span>
        </AlertDescription>
      </Alert>
    )

  // Not on yet: the agent turns them on itself the first time it runs. Nothing for the owner to do.
  return (
    <Panel
      className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:p-6"
      role="status"
      data-testid="waiting-for-agent"
    >
      <div className="flex min-w-0 gap-3.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border ring-inset">
          <Clock3Icon className="size-4" aria-hidden />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="text-[0.9375rem] leading-6 font-semibold">Private payments: waiting for {name}</h3>
          <p className="max-w-[60ch] text-sm text-muted-foreground">
            {name} turns on private payments by itself the first time it runs. There’s nothing for you to do.
          </p>
        </div>
      </div>
      <Button variant="outline" className="shrink-0" onClick={() => void check()} disabled={checking}>
        {checking ? <Spinner data-icon="inline-start" /> : <RefreshCwIcon data-icon="inline-start" />}
        Check again
      </Button>
    </Panel>
  )
}

/** Private payments are on: a short confirmation (for places that show the agent's state). */
export function PrivatePaymentsOn({ name }: { name: string }) {
  return (
    <Alert variant="success" role="status">
      <CircleCheckIcon />
      <AlertDescription>{name}’s private payments are on.</AlertDescription>
    </Alert>
  )
}
