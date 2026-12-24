import { DownloadIcon, FileKeyIcon } from "lucide-react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { isBnb } from "@/lib/network-choice"
import { download, setupFileName } from "@/lib/typhoon/format"
import { useTyphoon } from "@/lib/typhoon/store"
import { Panel } from "./layout"

/** The one-time setup-file hand-off, shown after creating a vault or rotating the agent key. */
export function HandoffCard() {
  const t = useTyphoon()
  const handoff = t.session.handoff
  if (!handoff) return null
  const name = t.vaultLabel
  return (
    <Panel
      className="overflow-hidden shadow-[0_0_0_1px_color-mix(in_oklab,var(--signal)_42%,transparent),0_12px_32px_-20px_color-mix(in_oklab,var(--signal)_60%,transparent)]"
      role="region"
      aria-labelledby="handoff-title"
    >
      <div className="flex flex-col gap-5 p-5 sm:p-6 md:flex-row md:items-start md:justify-between md:gap-8">
        <div className="flex min-w-0 gap-4">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-signal/10 text-signal ring-1 ring-signal/25 ring-inset">
            <FileKeyIcon className="size-5" aria-hidden />
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              <h2 id="handoff-title" className="heading text-[1.0625rem] leading-6">
                Give this setup file to {name} now
              </h2>
              <span className="rounded-full bg-signal/10 px-2 py-0.5 text-[0.6875rem] font-medium text-signal">Shown once</span>
            </div>
            <p className="max-w-[62ch] text-sm leading-relaxed text-muted-foreground">
              When {name} asks for its setup file, download it here and tell {name} it’s downloaded. It picks the file up and
              stores it safely by itself. Keep it private, and never paste what’s inside it into a chat.
            </p>
            <p className="max-w-[62ch] text-[0.8125rem] leading-relaxed text-muted-foreground">
              Each agent needs its own file. You can get it again from the{" "}
              <a href="#/agents" className="text-foreground underline decoration-border underline-offset-4 hover:decoration-foreground">
                Agents
              </a>{" "}
              page by signing with your wallet.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 md:w-56 md:flex-col md:items-stretch">
          <Button onClick={() => download(setupFileName(name, isBnb(t.settings.chainId)), handoff)}>
            <DownloadIcon data-icon="inline-start" />
            Download setup file
          </Button>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="ghost" className="text-muted-foreground">
                I saved it, hide this
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Hide the setup file?</AlertDialogTitle>
                <AlertDialogDescription>You can get it again from the Agents page by signing with this wallet.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Keep showing</AlertDialogCancel>
                <AlertDialogAction onClick={t.hideHandoff}>I saved it</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>
    </Panel>
  )
}
