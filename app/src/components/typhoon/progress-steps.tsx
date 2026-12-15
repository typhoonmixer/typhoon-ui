import { CheckIcon, LoaderCircleIcon } from "lucide-react"

import type { FundStep } from "@/lib/typhoon/fund"
import { cn } from "@/lib/utils"

/** The phases the owner sees for a multi-step operation, and which steps belong to each. */
export type Phases = [string, FundStep["step"][]][]

/** A row of phases (done, current, upcoming) with one plain sentence about what's happening now. */
export function ProgressSteps({ step, phases, text }: { step: FundStep; phases: Phases; text: string }) {
  const at = phases.findIndex(([, steps]) => steps.includes(step.step))
  return (
    <div className="flex flex-col gap-4 rounded-xl border bg-muted/30 p-4">
      <ol className="grid grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-4">
        {phases.map(([label], i) => {
          const done = i < at || step.step === "done"
          const current = i === at && step.step !== "done"
          return (
            <li key={label} className="flex flex-col gap-2" aria-current={current ? "step" : undefined}>
              <span
                className={cn(
                  "h-1 rounded-full transition-colors duration-500",
                  done ? "bg-success" : current ? "bg-foreground/70" : "bg-border"
                )}
              />
              <span
                className={cn(
                  "flex items-center gap-1.5 text-xs",
                  done || current ? "text-foreground" : "text-muted-foreground"
                )}
              >
                {done ? (
                  <CheckIcon className="size-3.5 text-success" aria-label="Done" />
                ) : current ? (
                  <LoaderCircleIcon className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />
                ) : null}
                {label}
              </span>
            </li>
          )
        })}
      </ol>
      <p className="text-sm text-muted-foreground">{text}</p>
    </div>
  )
}
