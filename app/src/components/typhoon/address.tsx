import { hex, short } from "@/lib/typhoon/format"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { CopyIconButton } from "./copy-button"

/** A truncated felt/address with the full value in a tooltip and a copy button. */
export function Address({ value, full = false, className }: { value: bigint; full?: boolean; className?: string }) {
  const h = hex(value)
  return (
    <span className={cn("inline-flex min-w-0 max-w-full items-center gap-1", className)}>
      <Tooltip>
        <TooltipTrigger asChild>
          <code className={cn("font-mono text-[0.9375rem] tabular-nums", full ? "break-all" : "truncate")} tabIndex={0} translate="no">
            {full ? h : short(value)}
          </code>
        </TooltipTrigger>
        <TooltipContent className="max-w-none font-mono">{h}</TooltipContent>
      </Tooltip>
      <CopyIconButton value={h} label="Copy address" />
    </span>
  )
}
