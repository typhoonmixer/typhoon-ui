import { CircleCheckIcon, CircleAlertIcon } from "lucide-react"

import { Alert, AlertDescription } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
import type { Status } from "@/lib/typhoon/store"

/** Inline feedback for an on-chain operation (pending → done / failed). */
export function StatusAlert({ status }: { status?: Status }) {
  if (!status) return null
  return (
    <Alert variant={status.kind === "err" ? "destructive" : "default"} role="status" aria-live="polite">
      {status.kind === "pending" ? <Spinner /> : status.kind === "ok" ? <CircleCheckIcon className="text-success" /> : <CircleAlertIcon />}
      <AlertDescription className="break-words">{status.text}</AlertDescription>
    </Alert>
  )
}
