import {
  ArrowUpRightIcon,
  BotIcon,
  CheckCircle2Icon,
  CircleDashedIcon,
  LockKeyholeIcon,
  PauseCircleIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { AgentAvatar } from "@/components/typhoon/agent-avatar"
import { CopyButton } from "@/components/typhoon/copy-button"
import { PageHeader, Panel, Section, Steps } from "@/components/typhoon/layout"
import { hrefOf } from "@/lib/router"
import { isBnb } from "@/lib/network-choice"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

/** The one thing the human ever does to set up an agent: say this to it. */
const SKILL_NAME = "typhoon-agentic-wallet"
export const SETUP_SENTENCE = `install the skill ${SKILL_NAME} from skills.sh`
/** The same install, run by the owner in a terminal instead. */
export const INSTALL_COMMAND = "npx skills add typhoonmixer/typhoon-agentic-wallet"

/** BNB Chain testnet's skill: the same sentence and command as Starknet's, for typhoon-agentic-wallet-evm. */
const BNB_SKILL_NAME = "typhoon-agentic-wallet-evm"
const BNB_SKILL_URL = "https://github.com/typhoonmixer/typhoon-agentic-wallet-evm/tree/main/skills/typhoon-agentic-wallet-evm"
const BNB_SETUP_SENTENCE = `install the skill ${BNB_SKILL_NAME} from skills.sh`

/** The skill for the network the app is on. */
function useSkill() {
  const bnb = isBnb(useTyphoon().settings.chainId)
  return bnb
    ? { name: BNB_SKILL_NAME, sentence: BNB_SETUP_SENTENCE, command: "npx skills add typhoonmixer/typhoon-agentic-wallet-evm", docs: BNB_SKILL_URL }
    : {
        name: SKILL_NAME,
        sentence: SETUP_SENTENCE,
        command: INSTALL_COMMAND,
        docs: import.meta.env.BASE_URL + "skill/typhoon-agentic-wallet/SKILL.md",
      }
}

/** The sentence as it will look in the owner's chat with their agent, with the agent about to reply. */
function Hero() {
  const skill = useSkill()
  const [before, after] = skill.sentence.split(skill.name)
  return (
    <Panel className="overflow-hidden" role="region" aria-labelledby="say-this-title">
      <div className="flex flex-col gap-1 px-6 pt-6 sm:px-8 sm:pt-7">
        <h2 id="say-this-title" className="heading text-lg leading-7">
          Tell your agent this
        </h2>
        <p className="text-sm text-muted-foreground">It’s the only step you take.</p>
      </div>
      <div className="mx-6 mt-5 flex flex-col gap-3 rounded-xl border bg-muted/25 p-4 sm:mx-8 sm:p-5">
        <div className="flex items-end justify-end gap-2.5">
          <p className="max-w-[30rem] rounded-2xl rounded-br-md bg-primary px-4 py-3 text-lg leading-snug font-medium text-primary-foreground sm:text-xl">
            {before}
            {/* The skill's name never breaks at its hyphens. */}
            <span className="whitespace-nowrap" translate="no">
              {skill.name}
            </span>
            {after}
          </p>
          <span className="mb-1 text-xs text-muted-foreground">You</span>
        </div>
        <div className="flex items-end gap-2.5" aria-hidden>
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-card text-muted-foreground ring-1 ring-border">
            <BotIcon className="size-3.5" />
          </span>
          <span className="flex h-9 items-center gap-1 rounded-2xl rounded-bl-md border bg-card px-3.5">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="size-1.5 animate-pulse rounded-full bg-muted-foreground/60 motion-reduce:animate-none"
                style={{ animationDelay: `${i * 180}ms` }}
              />
            ))}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-3 px-6 pt-5 pb-6 sm:flex-row sm:items-center sm:px-8 sm:pb-7">
        <CopyButton value={skill.sentence} label="Copy sentence" variant="default" size="default" />
        <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          Send it the way you normally talk to your agent, in a chat or by voice. It works with AI agents that use skills, like
          Claude, Codex, Cursor and OpenClaw.
        </p>
      </div>
      <div className="flex flex-col gap-3 border-t px-6 py-5 sm:px-8">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-sm font-medium">Or install it yourself from a terminal</h3>
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            Run this on the computer your agent uses, then tell your agent to set up Typhoon.
          </p>
        </div>
        <div className="flex flex-col items-start gap-2">
          <code
            className="w-full overflow-x-auto rounded-lg border bg-muted/40 px-3 py-2 font-mono text-[0.8125rem] whitespace-nowrap"
            translate="no"
          >
            {skill.command}
          </code>
          <CopyButton value={skill.command} label="Copy command" />
        </div>
      </div>
    </Panel>
  )
}

function WhatHappensNext() {
  return (
    <Section title="What happens next" description="Your agent does the work. You only help once, with one click.">
      <Steps
        items={[
          {
            title: "Your agent installs Typhoon by itself",
            body: "It downloads the skill and checks that its computer can make private payments. You don’t need to do anything.",
          },
          {
            title: "It asks you for its setup file",
            body: "Open Agents, choose the agent, and click Download setup file. Then tell your agent it’s downloaded. It picks the file up and keeps it safe by itself.",
            extra: (
              <Button variant="outline" size="sm" className="mt-2 self-start" asChild>
                <a href={hrefOf("agents")}>
                  Go to Agents
                </a>
              </Button>
            ),
          },
          {
            title: "It’s ready, within your rules",
            body: "Your agent tells you it’s connected and how much it may spend. It can never change your rules or get around them.",
          },
        ]}
      />
    </Section>
  )
}

type Check = { label: string; done: boolean | undefined; doneText: string; waitText: string; icon?: typeof BotIcon }

function CheckRow({ c }: { c: Check }) {
  const Icon = c.done ? CheckCircle2Icon : (c.icon ?? CircleDashedIcon)
  return (
    <li className="flex items-start gap-3 border-b py-3 last:border-b-0">
      <Icon
        className={cn("mt-0.5 size-[1.125rem] shrink-0", c.done ? "text-success" : "text-faint")}
        aria-label={c.done ? "Done" : "Not yet"}
      />
      <div className="flex min-w-0 flex-col">
        <span className={cn("text-sm font-medium", !c.done && "text-muted-foreground")}>{c.label}</span>
        <span className="text-xs leading-relaxed text-muted-foreground">{c.done ? c.doneText : c.waitText}</span>
      </div>
    </li>
  )
}

function StatusEmpty({ text, action }: { text: string; action: React.ReactNode }) {
  return (
    <Panel className="flex flex-col gap-4 p-6">
      <h2 className="heading text-base leading-6">Your agent’s status</h2>
      <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
      {action}
    </Panel>
  )
}

/** Where the selected agent stands, from what its account reports on-chain. */
function AgentStatus() {
  const t = useTyphoon()
  if (!t.connected && t.restoring)
    return <StatusEmpty text="Reconnecting your wallet…" action={<Spinner />} />
  if (!t.connected)
    return (
      <StatusEmpty
        text="Connect your wallet to see whether your agent is set up and ready to pay."
        action={
          <Button className="self-start" onClick={() => void t.connectWallet()} disabled={t.busy.connect}>
            {t.busy.connect ? <Spinner data-icon="inline-start" /> : <WalletIcon data-icon="inline-start" />}
            Connect wallet
          </Button>
        }
      />
    )
  const vaults = t.session.vaults ?? []
  const v = vaults.find((x) => x.index === t.session.vaultIndex)
  if (!v)
    return (
      <StatusEmpty
        text="Add an agent first. It gets its own account, rules and setup file."
        action={
          <Button className="self-start" asChild>
            <a href={hrefOf("vault")}>
              Add an agent
            </a>
          </Button>
        }
      />
    )
  const name = t.vaultLabel
  const checks: Check[] = [
    {
      label: "Account created",
      done: true,
      doneText: `${name} has its own account in Typhoon.`,
      waitText: "",
    },
    {
      label: "Spending rules set",
      done: v.guardrailsVersion > 0n,
      doneText: "Your limits protect every payment.",
      waitText: "Set its spending rules on the Guardrails page before it can pay.",
    },
    {
      label: "Allowed to pay",
      done: v.hasAgent && !v.paused,
      icon: v.paused ? PauseCircleIcon : undefined,
      doneText: "Its payment key is active.",
      waitText: v.paused ? "Paused. Resume it on the Agents page." : "It has no payment key. Create one on the Agents page.",
    },
  ]
  const done = checks.filter((c) => c.done).length
  const ready = done === checks.length
  return (
    <Panel className="flex flex-col overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <AgentAvatar index={v.index} avatar={v.avatar} />
          <div className="flex min-w-0 flex-col leading-tight">
            <h2 className="heading truncate text-base leading-6">{name}</h2>
            <span className="num text-xs text-muted-foreground">
              {done} of {checks.length} ready
            </span>
          </div>
        </div>
        <Badge variant={ready ? "success" : "warning"}>{ready ? "Ready" : "In progress"}</Badge>
      </div>
      <ul className="flex flex-col px-5 pb-1">
        {checks.map((c) => (
          <CheckRow key={c.label} c={c} />
        ))}
      </ul>
      {vaults.length > 1 && (
        <p className="border-t bg-muted/35 px-5 py-3 text-xs text-muted-foreground">
          Showing {name}. Switch agents from the top bar to see another one.
        </p>
      )}
    </Panel>
  )
}

function SafeByDesign() {
  const points: [typeof BotIcon, string][] = [
    [ShieldCheckIcon, "Your agent can only spend within the rules you set, and it can never change them."],
    [LockKeyholeIcon, "Each agent’s setup file is private. Give it only to that agent and never paste what’s inside it into a chat."],
    [PauseCircleIcon, "You can pause an agent or replace its key at any time from the Agents page."],
  ]
  return (
    <Panel className="flex flex-col gap-3 p-5">
      <h2 className="heading text-base leading-6">Safe by design</h2>
      <ul className="flex flex-col gap-3">
        {points.map(([Icon, text]) => (
          <li key={text} className="flex gap-3 text-[0.8125rem] leading-relaxed text-muted-foreground">
            <Icon className="mt-0.5 size-4 shrink-0 text-steel" aria-hidden />
            <span>{text}</span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

export function DeveloperPage() {
  const skill = useSkill()
  return (
    <div className="flex flex-col">
      <PageHeader
        title="Connect your AI agent"
        description="Say one sentence to your agent. It installs Typhoon, sets itself up and tells you when it’s ready."
      />
      <div className="grid gap-6 @4xl/main:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Hero />
          <WhatHappensNext />
        </div>
        <aside className="flex flex-col gap-6 @4xl/main:sticky @4xl/main:top-20 @4xl/main:self-start" aria-label="Your agent">
          <AgentStatus />
          <SafeByDesign />
        </aside>
      </div>
      <div className="mt-10 flex justify-center">
        <a
          href={skill.docs}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          For developers: the skill’s documentation
          <ArrowUpRightIcon className="size-3" aria-hidden />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      </div>
    </div>
  )
}
