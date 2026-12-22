import { ShieldCheckIcon } from "lucide-react"

import { CopyButton } from "@/components/typhoon/copy-button"
import { idCheckExplanation, idCheckPrompt } from "@/lib/typhoon/core/index.ts"

/**
 * The one-time Laso ID check, inside the card of a service that needs it (Subscriptions, Venmo and
 * PayPal, Bank payments). Laso signs the owner in as that service's wallet, whose key only the agent
 * holds, so the agent makes the verification link: the owner asks it with the message shown here.
 * Renders nothing for services that need no ID check.
 */
export function IdCheckCallout({ kind, agentName }: { kind: number; agentName: string }) {
  const prompt = idCheckPrompt(kind)
  const why = idCheckExplanation(kind, agentName)
  if (!prompt || !why) return null
  return (
    <div
      role="note"
      aria-label="One-time ID check with Laso"
      className="flex flex-col gap-3 rounded-lg border border-warning/30 bg-warning/[0.07] p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium">One-time ID check with Laso</p>
          <p className="text-[0.8125rem] leading-relaxed text-foreground/80">{why}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:pl-[1.625rem]">
        <span className="text-xs text-muted-foreground">Ask {agentName.trim() || "your agent"}:</span>
        <code className="min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs break-words" translate="no">
          {prompt}
        </code>
        <CopyButton value={prompt} label="Copy" size="xs" />
      </div>
    </div>
  )
}
