import { CheckIcon, CopyIcon } from "lucide-react"
import * as React from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

/** Says "Copied" to screen readers, since the visible change is only an icon. */
function Announce({ copied }: { copied: boolean }) {
  return (
    <span className="sr-only" aria-live="polite">
      {copied ? "Copied" : ""}
    </span>
  )
}

function useCopy(value: string, label: string) {
  const [copied, setCopied] = React.useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}`)
    }
  }
  return { copied, copy }
}

/** Icon-only copy button with a tooltip. */
export function CopyIconButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const { copied, copy } = useCopy(value, label)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="ghost" size="icon-xs" onClick={copy} aria-label={label}>
          {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
          <Announce copied={copied} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{copied ? "Copied" : label}</TooltipContent>
    </Tooltip>
  )
}

/** Labelled copy button. */
export function CopyButton({
  value,
  label = "Copy",
  variant = "outline",
  size = "sm",
  className,
}: {
  value: string
  label?: string
  variant?: "outline" | "secondary" | "ghost" | "default"
  size?: "sm" | "default" | "xs" | "lg"
  className?: string
}) {
  const { copied, copy } = useCopy(value, label)
  return (
    <Button variant={variant} size={size} onClick={copy} className={className}>
      {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
      {/* Both labels share one cell, so the button keeps its width when it says "Copied". */}
      <span className="grid justify-items-center">
        <span className={cn("col-start-1 row-start-1", copied && "invisible")}>{label}</span>
        <span className={cn("col-start-1 row-start-1", !copied && "invisible")}>Copied</span>
      </span>
      <Announce copied={copied} />
    </Button>
  )
}
