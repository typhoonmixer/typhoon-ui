import * as React from "react"
import { CheckIcon, CreditCardIcon, ShieldCheckIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/typhoon/copy-button"
import {
  humanStepNote,
  idCheckBadgeLabel,
  idCheckDismissLabel,
  idCheckExplanation,
  idCheckFootnote,
  idCheckHeading,
  idCheckPrompt,
  idCheckSteps,
  idCheckUndoLabel,
} from "@/lib/typhoon/core/index.ts"
import { type AddressLike, idCheckStorageKey, useLasoIdVerified } from "@/lib/typhoon/id-check-storage"

const quietButton = "h-auto px-0 text-xs font-normal text-muted-foreground hover:text-foreground"

/**
 * The one-time Laso setup or ID check, inside the card of a service that needs it: Subscriptions
 * (3 steps), Bank payments (2 steps) and Venmo and PayPal (one ID check). Laso signs the owner in
 * as that service's wallet, whose key only the agent holds, so the agent makes the links: the owner
 * asks it with the message shown here.
 *
 * Once the owner marks it done ("Already completed" or "Already verified"), or the service wallet
 * has paid Laso before, the amber note gives way to a small green "Setup complete" or "ID verified"
 * pill; the instructions can be shown again.
 * Renders nothing for services that need no setup.
 */
export function IdCheckCallout({
  kind,
  agentName,
  vaultAddress,
  serviceWalletAddress,
  hasPaidToLaso,
}: {
  kind: number
  agentName: string
  vaultAddress?: AddressLike
  serviceWalletAddress?: AddressLike
  hasPaidToLaso?: boolean
}) {
  const prompt = idCheckPrompt(kind)
  const why = idCheckExplanation(kind, agentName)
  const heading = idCheckHeading(kind) ?? "One-time ID check with Laso"
  const steps = idCheckSteps(kind)
  const footnote = idCheckFootnote(kind, agentName)
  const doneLabel = idCheckBadgeLabel(kind, true)
  const { verified, stored, markVerified, clearVerified } = useLasoIdVerified(
    vaultAddress,
    serviceWalletAddress,
    hasPaidToLaso
  )
  const [showInstructions, setShowInstructions] = React.useState(false)
  // Without the service wallet's address there is nothing to remember the choice against.
  const canRemember = idCheckStorageKey(vaultAddress, serviceWalletAddress) !== undefined
  if (!prompt || !why) return null

  const title = (
    <div className="flex items-center gap-2.5">
      <ShieldCheckIcon className="size-4 shrink-0 text-warning" aria-hidden />
      <p className="text-sm font-medium">{heading}</p>
    </div>
  )
  const head = (
    <div className="flex flex-col gap-1">
      {title}
      <p className="text-[0.8125rem] leading-relaxed text-foreground/80 sm:pl-[1.625rem]">{why}</p>
    </div>
  )
  const details = (
    <>
      {steps.length > 0 && (
        <ol className="flex list-decimal flex-col gap-1 pl-5 text-[0.8125rem] leading-relaxed text-foreground/90 marker:text-muted-foreground sm:ml-[1.625rem]">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      {footnote && <p className="text-xs leading-relaxed text-muted-foreground sm:pl-[1.625rem]">{footnote}</p>}
      <div className="flex flex-wrap items-center gap-2 sm:pl-[1.625rem]">
        <span className="text-xs text-muted-foreground">Ask {agentName.trim() || "your agent"}:</span>
        <code className="min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs break-words" translate="no">
          {prompt}
        </code>
        <CopyButton value={prompt} label="Copy" size="xs" />
      </div>
    </>
  )
  const instructions = (
    <>
      {head}
      {details}
    </>
  )

  if (verified) {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Badge variant="success">
            <CheckIcon aria-hidden />
            {doneLabel}
          </Badge>
          <Button
            type="button"
            variant="link"
            size="xs"
            className={quietButton}
            aria-expanded={showInstructions}
            onClick={() => setShowInstructions((v) => !v)}
          >
            {showInstructions ? "Hide instructions" : "Show instructions"}
          </Button>
        </div>
        {showInstructions && (
          <div
            role="note"
            aria-label={heading}
            className="flex flex-col gap-3 rounded-lg border bg-muted/30 p-3.5"
          >
            {instructions}
            {stored && hasPaidToLaso !== true && (
              <div className="sm:pl-[1.625rem]">
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className={quietButton}
                  onClick={() => {
                    clearVerified()
                    setShowInstructions(false)
                  }}
                >
                  {idCheckUndoLabel(kind)}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      role="note"
      aria-label={heading}
      className="flex flex-col gap-3 rounded-lg border border-warning/30 bg-warning/[0.07] p-3.5"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">{title}</div>
        {canRemember && (
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0 self-start sm:ml-2"
            onClick={markVerified}
          >
            <CheckIcon data-icon="inline-start" />
            {idCheckDismissLabel(kind)}
          </Button>
        )}
      </div>
      <p className="text-[0.8125rem] leading-relaxed text-foreground/80 sm:pl-[1.625rem]">{why}</p>
      {details}
    </div>
  )
}

/**
 * The small pill in a service's header: "3-step Laso setup", "2-step Laso setup" or "ID check with
 * Laso" until it is done, then the green "Setup complete" or "ID verified".
 */
export function IdCheckBadge({
  kind,
  vaultAddress,
  serviceWalletAddress,
}: {
  kind: number
  vaultAddress?: AddressLike
  serviceWalletAddress?: AddressLike
}) {
  const { verified } = useLasoIdVerified(vaultAddress, serviceWalletAddress)
  if (verified)
    return (
      <Badge variant="success">
        <CheckIcon aria-hidden />
        {idCheckBadgeLabel(kind, true)}
      </Badge>
    )
  return <Badge variant="neutral">{idCheckBadgeLabel(kind, false)}</Badge>
}

/**
 * The short note for Payouts to a debit card: no upfront ID check, and the recipient claims each
 * payout by entering their debit card details on the payout link. Renders nothing for other services.
 */
export function HumanStepNote({ kind }: { kind: number }) {
  const note = humanStepNote(kind)
  if (!note) return null
  return (
    <p role="note" className="flex items-start gap-2 rounded-lg border bg-muted/30 p-3 text-[0.8125rem] leading-relaxed text-foreground/80">
      <CreditCardIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span>{note}</span>
    </p>
  )
}
