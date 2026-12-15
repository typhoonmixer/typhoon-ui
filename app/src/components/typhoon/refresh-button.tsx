import { RefreshCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"

/** Reloads what the page shows. On phones it is just the icon, so it fits beside the page title. */
export function RefreshButton({ onClick, busy = false }: { onClick: () => void; busy?: boolean }) {
  return (
    // The label stays put while busy (no width jump); the spinner says it's working.
    <Button variant="outline" onClick={onClick} disabled={busy} aria-busy={busy} className="max-sm:w-9 max-sm:px-0">
      {busy ? <Spinner /> : <RefreshCwIcon aria-hidden />}
      <span className="max-sm:sr-only">Refresh</span>
    </Button>
  )
}
