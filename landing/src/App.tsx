import { Atom, Wallet, Blocks, CandlestickChart, CreditCard, Clock3, ShieldAlert, Award, TrendingUp, ArrowRight, ArrowUpRight, Check, Eye, EyeOff, KeyRound, Lock, ShieldCheck, Sparkles, X as XIcon, CalendarDays, Gauge, Coins, Bot, LoaderCircle } from "lucide-react"
import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import { CipherTexture, Github, Linkedin, Logo, StormDial, XLogo } from "./visuals"
import { CountUp, prefersReducedMotion, useInView, useScrollEffects } from "./motion"
import { ThemeToggle } from "./theme"
import { APP_URL } from "./config"

const CALENDLY = "https://calendly.com/esdrassenasantos/30min"
const GITHUB = "https://github.com/typhoonmixer"
const FOUNDER_GITHUB = "https://github.com/esdras-sena"
const LINKEDIN = "https://www.linkedin.com/in/esdras-santos-285ss"
const X_URL = "https://x.com/Typhoon_agentic"
const SKILL = "typhoon-agentic-wallet"

/** Stagger index for scroll reveals. */
const d = (i: number) => ({ "--d": i }) as CSSProperties

function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={"mx-auto w-full max-w-[1200px] px-5 sm:px-8 " + className}>{children}</div>
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="mb-4 text-[13px] font-semibold tracking-[0.14em] text-signal uppercase">{children}</p>
}

function SectionHead({ eyebrow, title, lede, center = false }: { eyebrow: string; title: ReactNode; lede?: ReactNode; center?: boolean }) {
  return (
    <div data-reveal className={center ? "mx-auto max-w-[720px] text-center" : "max-w-[720px]"}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="text-[32px] leading-[1.1] font-semibold text-cloud sm:text-[44px]">{title}</h2>
      {lede && <p className="mt-5 text-[17px] leading-relaxed text-mist sm:text-lg">{lede}</p>}
    </div>
  )
}

function PrimaryCta({ children = "Talk to the founder", className = "" }: { children?: ReactNode; className?: string }) {
  return (
    <a href={CALENDLY} target="_blank" rel="noreferrer" className={"group inline-flex h-12 items-center gap-2 rounded-full bg-cloud px-6 text-[15px] font-semibold text-ink shadow-[0_8px_30px_-8px_var(--cta-glow)] transition hover:-translate-y-px hover:bg-pop " + className}>
      <CalendarDays className="size-4" aria-hidden="true" />
      {children}
      <ArrowRight className="size-4 transition group-hover:translate-x-0.5" aria-hidden="true" />
    </a>
  )
}

function LaunchApp({ size = "md", className = "" }: { size?: "sm" | "md"; className?: string }) {
  return (
    <a href={APP_URL} className={"group relative inline-flex shrink-0 items-center gap-1.5 overflow-hidden rounded-full bg-[linear-gradient(180deg,#d4467a,#a12a55)] font-semibold text-white shadow-[0_10px_28px_-12px_rgb(161_42_85/0.75),inset_0_1px_0_rgb(255_255_255/0.22)] transition hover:-translate-y-px hover:brightness-110 " + (size === "sm" ? "h-9 px-4 text-sm" : "h-12 px-5 text-[15px]") + " " + className}>
      <span className="pointer-events-none absolute inset-0 -translate-x-full bg-[linear-gradient(110deg,transparent_30%,rgb(255_255_255/0.28),transparent_70%)] transition-transform duration-700 group-hover:translate-x-full" aria-hidden="true" />
      Launch app
      <ArrowRight className="size-4 transition group-hover:translate-x-0.5" aria-hidden="true" />
    </a>
  )
}

/* ------------------------------------------------------------------ nav */
function Nav() {
  return (
    <header className="sticky top-0 z-50 border-b border-line bg-bg/75 backdrop-blur-xl transition-shadow duration-300 [.scrolled_&]:shadow-[0_10px_30px_-20px_rgb(16_34_66/0.45)]">
      <Container className="flex h-16 items-center justify-between gap-3">
        <a href="#top" className="flex items-center gap-2.5 text-[17px] font-semibold tracking-tight" aria-label="Typhoon, back to top">
          <Logo className="size-7" />
          Typhoon
        </a>
        <nav aria-label="Sections" className="hidden items-center gap-5 text-sm text-mist lg:flex xl:gap-7">
          {[["#guardrails", "Guardrails"], ["#how", "How it works"], ["#defi", "DeFi"], ["#why-now", "Why now"], ["#security", "Security"], ["#business", "Business"], ["#team", "Team"]].map(([href, label]) => (
            <a key={href} href={href} data-secondary={href === "#why-now" ? "" : undefined} className="relative whitespace-nowrap max-xl:data-[secondary]:hidden py-1 transition-colors hover:text-cloud after:absolute after:inset-x-0 after:-bottom-0.5 after:h-px after:origin-left after:scale-x-0 after:bg-signal after:transition-transform after:duration-300 hover:after:scale-x-100">{label}</a>
          ))}
        </nav>
        <div className="flex items-center gap-2">
          <ThemeToggle />
          <a href={CALENDLY} target="_blank" rel="noreferrer" className="hidden h-9 items-center gap-1.5 rounded-full border border-line-strong px-4 text-sm font-semibold text-cloud transition hover:bg-raised sm:inline-flex">
            Talk to the founder <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </a>
          <LaunchApp size="sm" />
        </div>
      </Container>
      <div className="scroll-progress absolute inset-x-0 -bottom-px h-px bg-gradient-to-r from-signal via-signal to-steel" aria-hidden="true" />
    </header>
  )
}

/* ------------------------------------------------------------------ hero visual */
type Attempt = { status: "allowed" | "blocked" | "approval"; what: string; amount: string; note: string; rule: number }
type Guardrail = {
  label: string
  title: string
  icon: typeof Bot
  controls: string[]
  rules: [string, string][]
  attempts: Attempt[]
}

// Keep the overview and demo in the same order as the app's Guardrails tabs.
const GUARDRAILS: Guardrail[] = [
  {
    label: "Spending & wallets",
    title: "Spending & wallets",
    icon: Wallet,
    controls: [
      "Set a dollar budget per payment and per hour, day or week. Give individual tokens their own limits.",
      "Choose trusted wallets, cap payments to each one and decide whether to allow public withdrawals.",
      "Limit how many payments your agent can make per period and set an end date.",
    ],
    rules: [["Max per payment", "$50"], ["Daily budget", "$200"], ["Recipients", "My list only"]],
    attempts: [
      { status: "allowed", what: "Paid for data", amount: "$12", note: "Paid a trusted wallet privately", rule: -1 },
      { status: "blocked", what: "New wallet", amount: "$25", note: "Blocked. Wallet isn’t on your list", rule: 2 },
      { status: "blocked", what: "API invoice", amount: "$75", note: "Blocked by the $50 payment limit", rule: 0 },
      { status: "allowed", what: "Paid for API use", amount: "$8", note: "Paid a trusted wallet privately", rule: -1 },
    ],
  },
  {
    label: "Apps",
    title: "DeFi apps",
    icon: Blocks,
    controls: [
      "Your agent can use only the apps you enable.",
      "Allow swaps on AVNU or Ekubo, staking on Endur or lending on Vesu.",
      "Spending limits cap what goes into apps. Enabling trading restricts DeFi to swaps against USDC under your trading rules.",
    ],
    rules: [["Allowed apps", "Endur · Vesu"], ["Daily STRK limit", "100 STRK"], ["Daily USDC limit", "200 USDC"]],
    attempts: [
      { status: "allowed", what: "Staked on Endur", amount: "20 STRK", note: "Within your STRK limit", rule: -1 },
      { status: "blocked", what: "Ekubo swap", amount: "10 USDC", note: "Blocked. Ekubo isn’t enabled", rule: 0 },
      { status: "blocked", what: "Vesu loan", amount: "250 USDC", note: "Blocked by the daily USDC limit", rule: 2 },
      { status: "allowed", what: "Lent on Vesu", amount: "50 USDC", note: "Within your USDC limit", rule: -1 },
    ],
  },
  {
    label: "Real-world",
    title: "Real-world payments",
    icon: CreditCard,
    controls: [
      "Use USDC through Laso for one-time cards, gift cards and subscriptions.",
      "Enable US bank transfers, debit card payouts, Venmo or PayPal. Some services require ID or charge fees.",
      "Set a maximum per purchase for each service. Review every request or let smaller purchases go through automatically.",
    ],
    rules: [["Service", "US prepaid card"], ["Max per purchase", "$100"], ["Auto-spend limit", "$25"]],
    attempts: [
      { status: "allowed", what: "Funded a card", amount: "$20", note: "Within the $25 automatic spend limit", rule: -1 },
      { status: "blocked", what: "Online order", amount: "$125", note: "Blocked by the $100 purchase limit", rule: 1 },
      { status: "approval", what: "Online order", amount: "$60", note: "Over $25. Waiting for your approval", rule: 2 },
      { status: "allowed", what: "Funded a card", amount: "$15", note: "Within the $25 automatic spend limit", rule: -1 },
    ],
  },
  {
    label: "Trading",
    title: "Trading guardrails",
    icon: CandlestickChart,
    controls: [
      "Choose which tokens your agent can buy and sell against USDC. Cap each position and total exposure.",
      "Set daily loss limits, pauses after losing trades and rules for when to sell.",
      "Approve every buy by default or set an automatic buy limit. You can also restrict the agent to trading only.",
    ],
    rules: [["Allowed tokens", "ETH · STRK"], ["Max per position", "$250"], ["Auto-buy limit", "$50"]],
    attempts: [
      { status: "allowed", what: "Bought ETH", amount: "$40", note: "Within the $50 automatic buy limit", rule: -1 },
      { status: "blocked", what: "Buy STRK", amount: "$300", note: "Blocked by the $250 position limit", rule: 1 },
      { status: "approval", what: "Buy STRK", amount: "$80", note: "Over $50. Waiting for your approval", rule: 2 },
      { status: "allowed", what: "Bought STRK", amount: "$25", note: "Within the $50 automatic buy limit", rule: -1 },
    ],
  },
]
/* The feed shows the newest two attempts. This order brings it back to its starting state ([0, 1]) every loop. */
const CYCLE = [2, 3, 1, 0]
type FeedItem = { key: string; idx: number; checking: boolean; fresh: boolean }

function Rule({ label, value, scan, flagged, delay }: { label: string; value: string; scan: string | null; flagged: boolean; delay: number }) {
  return (
    <div className={"relative flex items-center justify-between gap-4 overflow-hidden rounded-xl border px-4 py-3 transition-colors duration-300 " + (flagged ? "border-signal/45 bg-signal/[0.07]" : "border-line bg-ink/40")}>
      {scan && <span key={scan} className="row-flash pointer-events-none absolute inset-0" style={{ animationDelay: delay * 120 + "ms" }} aria-hidden="true" />}
      <span className="relative text-[13px] text-mist">{label}</span>
      <span className={"relative shrink-0 text-right text-[14px] font-semibold tabular-nums transition-colors " + (flagged ? "text-signal" : "text-cloud")}>{value}</span>
    </div>
  )
}

function Activity({ a, checking, fresh }: { a: Attempt; checking: boolean; fresh: boolean }) {
  const blocked = a.status === "blocked"
  const Icon = blocked ? XIcon : a.status === "approval" ? Clock3 : Check
  const tone = blocked ? "text-signal" : a.status === "approval" ? "text-steel" : "text-success"
  return (
    <div className={"flex min-h-[66px] items-start gap-3 rounded-xl border border-line bg-ink/40 px-4 py-3 " + (fresh ? "feed-in" : "")}>
      {checking ? (
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-steel/12 text-steel"><LoaderCircle className="spin size-3.5" aria-hidden="true" /></span>
      ) : (
        <span className={"mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-current/10 " + tone + (fresh ? " pop" : "")}>
          <Icon className="size-3.5" aria-hidden="true" />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[14px] font-medium text-cloud">{a.what}</span>
          <span className={"shrink-0 whitespace-nowrap text-[14px] font-semibold tabular-nums transition-colors " + (checking || !blocked ? "text-cloud" : "text-faint line-through")}>{a.amount}</span>
        </div>
        {checking ? (
          <p className="mt-1 flex items-center gap-2 text-[12.5px] text-faint">Checking your rules<span className="shimmer h-1.5 w-20 rounded-full bg-steel/10" aria-hidden="true" /></p>
        ) : (
          <p className={"mt-0.5 text-[12.5px] " + tone + (fresh ? " fade-in" : "")}>{a.note}</p>
        )}
      </div>
    </div>
  )
}

function ExampleActivity({ rules, attempts }: Guardrail) {
  const [ref, inView] = useInView<HTMLDivElement>()
  const [feed, setFeed] = useState<FeedItem[]>([
    { key: "s0", idx: 0, checking: false, fresh: false },
    { key: "s1", idx: 1, checking: false, fresh: false },
  ])
  const [step, setStep] = useState(0)
  const [flag, setFlag] = useState(-1)
  const [pulse, setPulse] = useState(0)

  useEffect(() => {
    if (!inView || prefersReducedMotion()) return
    const idx = CYCLE[step % CYCLE.length]
    const key = "a" + step
    const timers = [
      window.setTimeout(() => {
        setFlag(-1)
        setFeed((f) => [{ key, idx, checking: true, fresh: true }, ...f.filter((item) => item.key !== key)].slice(0, 2))
      }, step === 0 ? 2200 : 2600),
    ]
    timers.push(window.setTimeout(() => {
      setFeed((f) => f.map((it) => (it.key === key ? { ...it, checking: false } : it)))
      setFlag(attempts[idx].rule)
      if (attempts[idx].status === "allowed") setPulse((p) => p + 1)
    }, (step === 0 ? 2200 : 2600) + 1500))
    timers.push(window.setTimeout(() => setStep((s) => s + 1), (step === 0 ? 2200 : 2600) + 1500 + 1700))
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [inView, step, attempts])

  const checkingKey = feed.find((f) => f.checking)?.key ?? null

  return (
    <div ref={ref}>
      <p className="mt-6 mb-2 text-[12px] font-medium tracking-wide text-faint uppercase">Rules you set</p>
      <div className="grid gap-2">
        {rules.map(([label, value], i) => <Rule key={label} label={label} value={value} scan={checkingKey} flagged={flag === i} delay={i} />)}
      </div>

      <p className="mt-6 mb-2 text-[12px] font-medium tracking-wide text-faint uppercase">What the agent tried</p>
      <div className="grid gap-2" aria-live="off">
        {feed.map((it) => <Activity key={it.key} a={attempts[it.idx]} checking={it.checking} fresh={it.fresh} />)}
      </div>

      <div className="mt-6 rounded-xl border border-dashed border-line-strong p-4">
        <p className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-faint"><EyeOff className="size-3.5" aria-hidden="true" /> Your encrypted guardrails</p>
        <CipherTexture rows={3} seed={11} live pulse={pulse} />
      </div>
    </div>
  )
}

function AgentConsole() {
  const [selected, setSelected] = useState(0)
  return (
    <div className="enter relative min-w-0" style={d(3)}>
      <div className="float-a absolute -inset-10 -z-10 rounded-[48px] bg-[radial-gradient(closest-side,var(--glow-steel),transparent)]" aria-hidden="true" />
      <figure className="panel min-w-0 rounded-[22px] p-5 sm:p-6" aria-label="Example: an agent's wallet in the Typhoon app">
        <div className="-mx-5 -mt-5 mb-5 flex items-center justify-between border-b border-line px-5 py-3 sm:-mx-6 sm:-mt-6 sm:px-6">
          <span className="flex items-center gap-2 text-[13px] font-medium text-mist"><Logo className="size-5" />Typhoon · Guardrails</span>
          <span className="rounded-full border border-line px-2 py-0.5 text-[11px] text-faint">Owner view</span>
        </div>
        <div role="group" aria-label="Guardrail examples" className="grid grid-cols-2 gap-1 rounded-xl bg-ink p-1">
          {GUARDRAILS.map(({ label, icon: Icon }, i) => (
            <button key={label} type="button" aria-pressed={selected === i} onClick={() => setSelected(i)}
              className={"flex cursor-pointer items-center justify-center gap-2 rounded-lg px-1 py-2.5 text-xs font-semibold transition min-[410px]:text-[13px] sm:text-sm " + (selected === i ? "bg-deck text-cloud shadow-sm" : "text-mist hover:text-cloud")}>
              <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden="true" />{label}
            </button>
          ))}
        </div>
        <ExampleActivity key={selected} {...GUARDRAILS[selected]} />
      </figure>
      <p className="mt-3 text-center text-[12px] text-faint">Example rules and activity. No funds move in this demo.</p>
    </div>
  )
}

/* ------------------------------------------------------------------ hero */
function Hero() {
  return (
    <section id="top" className="relative overflow-hidden">
      <div className="hero-grid absolute inset-0 [mask-image:radial-gradient(ellipse_70%_60%_at_50%_0%,#000_20%,transparent_75%)]" aria-hidden="true" />
      <div className="float-b absolute top-[-10%] right-[-10%] h-[720px] w-[720px] rounded-full bg-[radial-gradient(closest-side,var(--glow-steel),transparent)]" aria-hidden="true" />
      <div className="float-a absolute top-[30%] left-[-15%] h-[520px] w-[520px] rounded-full bg-[radial-gradient(closest-side,var(--glow-signal),transparent)]" aria-hidden="true" />
      <Container className="relative grid items-center gap-14 pt-12 pb-16 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:gap-16 lg:pt-16 lg:pb-16">
        <div>
          <p style={d(0)} className="enter inline-flex items-center gap-2 rounded-full border border-line bg-deck/70 shadow-sm px-3 py-1 text-[13px] text-mist">
            <Sparkles className="size-3.5 text-signal" aria-hidden="true" /> Quantum-resistant STARK proofs on Starknet
          </p>
          <h1 style={d(1)} className="enter mt-6 text-[42px] leading-[1.03] font-semibold text-cloud sm:text-[58px] lg:text-[64px]">
            A private wallet for your AI agent. <span className="block text-steel">You set the rules.</span>
          </h1>
          <p style={d(2)} className="enter mt-6 max-w-[560px] text-[18px] leading-relaxed text-mist sm:text-[19px]">
            Choose how much your agent can spend, who it can pay and which DeFi apps it can use. Set rules for real-world payments and trading. Typhoon checks them before funds leave the vault.
          </p>
          <div style={d(3)} className="enter mt-8 flex flex-wrap items-center gap-x-2 gap-y-3">
            <PrimaryCta />
            <LaunchApp />
            <a href="#guardrails" className="group inline-flex h-12 items-center gap-1.5 rounded-full px-2 text-[15px] font-semibold text-cloud transition hover:text-steel">
              Explore guardrails
              <ArrowRight className="size-4 rotate-90 transition group-hover:translate-y-0.5" aria-hidden="true" />
            </a>
          </div>
          <ul aria-label="Proof" style={d(4)} className="enter mt-10 grid max-w-[560px] grid-cols-2 gap-x-6 gap-y-4 border-t border-line pt-6">
            {[
              [ShieldCheck, "Audited by CODESPECT", "before our first launch"],
              [Award, <><CountUp to={45} prefix="$" suffix="K" /> in grants</>, "from the Starknet Foundation"],
              [TrendingUp, "Revenue from day one", "since the first launch"],
              [Atom, "Quantum-resistant", "STARK proofs on every payment"],
            ].map(([I, k, v]) => {
              const Icon = I as typeof Bot
              return (
                <li key={v as string} className="flex items-start gap-2.5">
                  <Icon className="mt-0.5 size-4 shrink-0 text-steel" aria-hidden="true" />
                  <span><span className="block text-[14px] font-semibold text-cloud">{k as ReactNode}</span><span className="block text-[13px] text-faint">{v as string}</span></span>
                </li>
              )
            })}
          </ul>
        </div>
        <AgentConsole />
      </Container>
    </section>
  )
}

function Guardrails() {
  return (
    <section id="guardrails" className="scroll-mt-16 border-y border-line bg-ink/40 py-20 sm:py-24">
      <Container>
        <SectionHead eyebrow="Guardrails" title="Choose what your agent can do on its own." lede="Each agent has its own encrypted rules. Only your wallet can change them. A STARK proof checks every transaction against those rules before it goes through." />
        <div className="mt-10 grid gap-5 md:grid-cols-2">
          {GUARDRAILS.map(({ icon: Icon, title, controls }, i) => (
            <article key={title} data-reveal style={d(i % 2)} className="panel spot rounded-3xl p-6 sm:p-7">
              <div className="flex items-center gap-3">
                <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-steel/10 text-steel"><Icon className="size-6" aria-hidden="true" /></span>
                <h3 className="text-xl font-semibold text-cloud sm:text-2xl">{title}</h3>
              </div>
              <ul className="mt-5 grid gap-3">
                {controls.map((control) => (
                  <li key={control} className="flex items-start gap-3 text-[15px] leading-relaxed text-mist">
                    <Check className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />{control}
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ problem */
function Problem() {
  const cards = [
    { icon: KeyRound, t: "Hallucination", d: "Hand an agent a wallet key today and it can spend everything in it. One hallucination can empty it.", f: "Typhoon: the agent can only spend what the owner's limits allow." },
    { icon: ShieldAlert, t: "Prompt injection", d: "One hidden instruction in an email, website or post can trick an agent into sending money to an attacker.", f: "Turn on the wallet list to block transfers to unfamiliar addresses." },
    { icon: Eye, t: "Everything is public", d: "On a public blockchain every payment shows your balance, who you pay and how often. For a business, that is its strategy on display.", f: "Typhoon: amounts and recipients stay private." },
    { icon: Lock, t: "Rules you can't enforce", d: "Spending limits kept in an app or a prompt are suggestions. A compromised agent, or a bug, can step around them.", f: "Typhoon: the limits are built into every payment with quantum-resistant proofs, so nothing can get around them." },
  ]
  return (
    <section className="py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="The problem" title="AI agents are getting wallets. Today's wallets weren't built for them." lede="Agents already buy data, pay for APIs and move funds for people. The tools they use force a bad choice: give the agent full control of public money, or keep a human approving every payment." />
        <div className="mt-14 grid gap-4 md:grid-cols-2">
          {cards.map(({ icon: I, t, d: desc, f }, i) => (
            <div key={t} data-reveal style={d(i)} className="panel lift spot flex flex-col rounded-2xl p-7">
              <span className="flex size-10 items-center justify-center rounded-xl bg-signal/12 text-signal"><I className="size-5" aria-hidden="true" /></span>
              <h3 className="mt-6 text-xl font-semibold text-cloud">{t}</h3>
              <p className="mt-2 flex-1 text-[16px] leading-relaxed text-mist">{desc}</p>
              <p className="mt-6 flex items-start gap-2 border-t border-line pt-5 text-[14px] font-medium text-cloud"><Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />{f}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ statement */
function Statement() {
  return (
    <section aria-label="In one line" className="relative overflow-hidden border-t border-line">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,var(--glow-signal),transparent_60%)]" aria-hidden="true" />
      <Container className="relative flex flex-col items-center gap-8 py-20 text-center sm:py-24 lg:flex-row lg:gap-14 lg:text-left">
        <div data-reveal><StormDial className="size-28 shrink-0 sm:size-36" tone="text-signal"><Logo className="size-10 sm:size-12" /></StormDial></div>
        <div data-reveal style={d(1)}>
          <p className="text-[34px] leading-[1.08] font-semibold text-cloud [font-stretch:112%] sm:text-[52px]">Give your agent a budget,<br className="hidden sm:block" /> <span className="whitespace-nowrap text-steel">not your keys.</span></p>
          <p className="mt-4 max-w-[640px] text-[17px] leading-relaxed text-mist sm:text-lg">The owner keeps the wallet. The agent gets exactly the spending power the owner grants, privately, and nothing more.</p>
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ how */
function FlowNode({ icon: I, step, title, desc, accent = false, node }: { icon: typeof Bot; step: string; title: string; desc: string; accent?: boolean; node: string }) {
  return (
    <div data-node={node} className={"relative min-w-0 flex-1 rounded-2xl border p-6 " + (accent ? "border-signal/40 bg-signal/[0.06]" : "border-line bg-ink/50")}>
      <div className="flex items-center gap-3">
        <span className={"flex size-10 items-center justify-center rounded-xl " + (accent ? "bg-signal/15 text-signal" : "bg-steel/12 text-steel")}><I className="size-5" aria-hidden="true" /></span>
        <span className="font-mono text-[12px] text-faint">{step}</span>
      </div>
      <h4 className="mt-5 text-[17px] font-semibold text-cloud">{title}</h4>
      <p className="mt-1.5 text-[15px] leading-relaxed text-mist">{desc}</p>
    </div>
  )
}

function Connector({ run }: { run: "1" | "2" }) {
  const dot = <span data-run={run} className="flow-dot size-[7px] rounded-full bg-signal shadow-[0_0_10px_2px_color-mix(in_oklab,var(--color-signal)_55%,transparent)]" />
  return (
    <div className="flex shrink-0 flex-col items-center justify-center py-1.5 lg:w-12 lg:flex-row lg:py-0" aria-hidden="true">
      <div className="flow-track flow-track-v h-7 w-px bg-line-strong lg:hidden">{dot}</div>
      <div className="flow-track flow-track-h hidden h-px w-8 bg-line-strong lg:block">{dot}</div>
      <ArrowRight className="-mt-1.5 size-3.5 rotate-90 text-faint lg:-ml-1 lg:mt-0 lg:rotate-0" />
    </div>
  )
}

function PaymentFlow() {
  return (
    <div className="flow mt-9" data-draw>
      <div className="flex flex-col lg:flex-row lg:items-stretch">
        <FlowNode node="agent" icon={Bot} step="Agent" title="The agent asks to pay" desc="Every request comes with evidence that it fits your limits: amount, daily total, token and app." />
        <Connector run="1" />
        <FlowNode node="check" icon={ShieldCheck} step="Typhoon" title="Your rules are checked" desc="By a quantum-resistant STARK proof, every time. No person or server can approve a payment that breaks them." accent />
        <Connector run="2" />
        <FlowNode node="pay" icon={Lock} step="Payment" title="The money moves privately" desc="Only approved payments go through, with the amount and the recipient hidden from the public." />
      </div>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <p data-chip="ok" className="flex items-center gap-2.5 rounded-xl border border-success/25 bg-success/[0.06] px-4 py-3 text-[15px] text-cloud"><Check className="size-4 shrink-0 text-success" aria-hidden="true" />Within the rules: paid, privately.</p>
        <p data-chip="no" className="flex items-center gap-2.5 rounded-xl border border-signal/25 bg-signal/[0.06] px-4 py-3 text-[15px] text-cloud"><XIcon className="size-4 shrink-0 text-signal" aria-hidden="true" />Breaks a rule: refused, nothing moves.</p>
      </div>
    </div>
  )
}


function How() {
  const steps = [
    { n: "01", t: "Create an agent", d: "Connect your wallet and press Create. Your agent gets its own budget, kept apart from the rest of your money." },
    { n: "02", t: "Set your guardrails", d: "Set a budget, choose trusted wallets and enable the apps your agent needs. For purchases and trades, decide when it needs your approval." },
    { n: "03", t: "Tell the agent one sentence", d: null },
  ]
  return (
    <section id="how" className="scroll-mt-16 border-t border-line bg-ink/40 py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="How it works" title="Give your agent a private wallet." lede="Typhoon checks your rules with a STARK proof before your agent can move funds from the vault." />
        <ol className="mt-14 grid gap-4 lg:grid-cols-3">
          {steps.map((s, i) => (
            <li key={s.n} data-reveal style={d(i)} className="panel lift spot flex flex-col rounded-2xl p-7">
              <span className="font-mono text-[13px] text-signal">{s.n}</span>
              <h3 className="mt-4 text-xl font-semibold text-cloud">{s.t}</h3>
              {s.d ? (
                <p className="mt-2 text-[16px] leading-relaxed text-mist">{s.d}</p>
              ) : (
                <>
                  <p className="mt-2 text-[16px] leading-relaxed text-mist">The agent takes care of the rest and is ready to pay.</p>
                  <div data-draw className="type-wrap mt-5 rounded-xl border border-line bg-ink/70 p-4">
                    <p className="text-[12px] text-faint">The owner types to their agent</p>
                    <p className="type-line mt-1.5 text-[16px] font-medium text-cloud">“Install the skill <span className="text-signal">{SKILL}</span>”<span className="caret" aria-hidden="true" /></p>
                  </div>
                </>
              )}
            </li>
          ))}
        </ol>

        <div data-reveal className="panel mt-6 rounded-3xl p-7 sm:p-10">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-end">
            <div className="max-w-[560px]">
              <h3 className="text-2xl font-semibold text-cloud sm:text-[28px]">How a private wallet payment works</h3>
              <p className="mt-3 text-[16px] leading-relaxed text-mist">For a wallet transfer, Typhoon checks the recipient and spending limits you set.</p>
            </div>
            <p className="text-[13px] text-faint">A payment goes through in full or not at all</p>
          </div>
          <PaymentFlow />
        </div>

        <div data-reveal className="mt-6 grid items-center gap-8 overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-deck to-ink p-7 sm:p-10 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
          <div>
            <p className="text-[13px] font-semibold tracking-[0.14em] text-signal uppercase">Private by default</p>
            <p className="mt-4 text-[22px] leading-snug font-medium text-cloud sm:text-[26px]">
              A quantum-resistant STARK proof confirms a private transfer follows your rules without revealing the amount, who gets paid, or the rules themselves.
            </p>
            <p className="mt-4 text-[16px] leading-relaxed text-mist">Your rules are stored encrypted. Only you and your agent can read them.</p>
          </div>
          <div className="min-w-0 rounded-2xl border border-line bg-ink/70 p-5">
            <p className="mb-3 flex items-center gap-1.5 text-[12px] font-medium text-faint"><EyeOff className="size-3.5" aria-hidden="true" /> The same payment, as the public sees it</p>
            <CipherTexture rows={7} seed={3} live />
          </div>
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ defi */
const DEFI_APPS: { id: string; name: string; kind: string; line: string; soon?: true }[] = [
  { id: "avnu", name: "AVNU", kind: "Swaps", line: "Swap at the best price found across exchanges." },
  { id: "ekubo", name: "Ekubo", kind: "Swaps", line: "Swap tokens straight from Ekubo's liquidity pools." },
  { id: "vesu", name: "Vesu", kind: "Lending", line: "Lend tokens to earn interest, and take them back." },
  { id: "endur", name: "Endur", kind: "Staking", line: "Stake STRK and earn staking rewards." },
  { id: "troves", name: "Troves", kind: "Yield vaults", line: "Deposit into yield vaults to earn, and withdraw.", soon: true },
  { id: "opus", name: "Opus", kind: "Borrowing", line: "Borrow CASH against your collateral, and close the position when done.", soon: true },
  { id: "supervega", name: "SuperVega", kind: "Options", line: "Buy options, exercise them and claim the payout.", soon: true },
  { id: "arcx", name: "ArcX", kind: "Points markets", line: "Trade points for USDC with limit and market orders.", soon: true },
  { id: "offmarket", name: "OFFMARKET", kind: "Prediction markets", line: "Trade on Polymarket privately, and bring the winnings back.", soon: true },
]

function DeFi() {
  const guards = [
    { icon: Gauge, t: "Inside your limits", d: "Spending limits cover funds sent into DeFi apps. When you enable trading, swaps follow your trading rules instead." },
    { icon: ShieldCheck, t: "Protected from prompt injection", d: "Choose which apps your agent can use and restrict transfers to trusted wallets." },
    { icon: Atom, t: "Quantum-resistant and private", d: "Every payment is proven with quantum-resistant STARKs, and the public can't see what your agent did." },
  ]
  return (
    <section id="defi" className="relative scroll-mt-16 overflow-hidden border-t border-line py-20 sm:py-28">
      <div className="pointer-events-none absolute top-[-20%] left-1/2 h-[560px] w-[900px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,var(--glow-steel-soft),transparent)]" aria-hidden="true" />
      <Container className="relative">
        <SectionHead eyebrow="DeFi for agents" title="Your agent puts money to work in DeFi. Only inside your rules." lede="Swap, lend and stake privately on 4 DeFi apps today, with borrowing, yield vaults, options and prediction markets coming soon. With trading enabled, your agent can only use DeFi apps for swaps against USDC." />
        <ul aria-label="DeFi apps your agent can use" className="mt-14 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DEFI_APPS.map((a, i) => (
            <li key={a.id} data-reveal style={d(i % 3)} className="panel lift spot group flex flex-col gap-4 rounded-2xl p-6 sm:max-lg:last:col-span-2">
              <div className="flex items-center gap-4">
                <img src={"/protocols/" + a.id + ".webp"} alt={a.name + " logo"} width={56} height={56} loading="lazy" decoding="async" className="size-14 shrink-0 rounded-xl object-cover shadow-sm ring-1 ring-line-strong transition duration-300 group-hover:scale-105" />
                <div className="min-w-0">
                  <h3 className="truncate text-lg font-semibold text-cloud">{a.name}</h3>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <span className="inline-block rounded-full border border-line bg-raised px-2.5 py-0.5 text-[12px] font-medium text-steel">{a.kind}</span>
                    {a.soon && <span className="inline-block rounded-full border border-signal/40 bg-signal/10 px-2.5 py-0.5 text-[12px] font-semibold text-signal">Coming soon</span>}
                  </div>
                </div>
              </div>
              <p className="text-[16px] leading-relaxed text-mist">{a.line}</p>
            </li>
          ))}
        </ul>
        <div data-reveal className="mt-4 flex flex-col gap-5 rounded-2xl border-2 border-dashed border-signal/45 bg-signal/[0.06] p-6 sm:flex-row sm:items-center sm:p-8">
          <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-signal/12 text-signal"><Sparkles className="size-7" aria-hidden="true" /></span>
          <div className="min-w-0 flex-1">
            <h3 className="text-2xl font-semibold tracking-tight text-cloud sm:text-[28px]">These apps are just the start.</h3>
            <p className="mt-2 text-[17px] leading-relaxed text-mist">Four are live today and five are coming soon. As Typhoon expands to EVM chains, the list of apps your agent can use keeps growing.</p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-signal/40 bg-bg px-4 py-2 text-[14px] font-semibold text-signal sm:self-center"><span className="size-2 animate-pulse rounded-full bg-signal" aria-hidden="true" />Expanding to EVM chains</span>
        </div>
        <div data-reveal className="mt-5 grid gap-px overflow-hidden rounded-2xl border border-line bg-line lg:grid-cols-3">
          {guards.map(({ icon: I, t, d: desc }) => (
            <div key={t} className="flex gap-4 bg-deck p-6">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-signal/12 text-signal"><I className="size-5" aria-hidden="true" /></span>
              <div>
                <h3 className="text-[16px] font-semibold text-cloud">{t}</h3>
                <p className="mt-1.5 text-[15px] leading-relaxed text-mist">{desc}</p>
              </div>
            </div>
          ))}
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ why now */
function WhyNow() {
  const items = [
    { d: "Aug 2024", t: "The US sets post-quantum security standards", x: "NIST finalizes its first encryption standards built to withstand quantum computers. Typhoon's payment proofs are quantum-resistant.", href: "https://www.nist.gov/news-events/news/2024/08/nist-releases-first-3-finalized-post-quantum-encryption-standards" },
    { d: "May 2025", t: "Coinbase launches x402", x: "A standard for AI agents to pay for APIs and content in stablecoins.", href: "https://www.coinbase.com/developer-platform/discover/launches/x402" },
    { d: "Sep 2025", t: "Stripe and OpenAI ship agentic checkout", x: "The Agentic Commerce Protocol lets agents buy on a user's behalf inside ChatGPT.", href: "https://stripe.com/newsroom/news/stripe-openai-instant-checkout" },
  ]
  return (
    <section id="why-now" className="scroll-mt-16 border-t border-line py-20 sm:py-28">
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-20">
        <SectionHead eyebrow="Why now" title="Agents have started paying. Nobody has made it safe or private." lede="The payment rails for agents arrived in the last two years. What's missing is the layer that lets an owner hand an agent money without handing over control, or their financial history." />
        <ol data-draw className="tl relative grid gap-3 before:absolute before:top-3 before:bottom-3 before:left-[7px] before:w-px">
          {items.map((it, i) => (
            <li key={it.t} data-reveal style={d(i)} className="relative pl-9">
              <span data-dot style={d(i)} className="absolute top-6 left-0 size-[15px] rounded-full border-2 border-signal bg-bg" aria-hidden="true" />
              <a href={it.href} target="_blank" rel="noreferrer" className="panel lift spot group block rounded-2xl p-6">
                <p className="font-mono text-[12.5px] text-signal">{it.d}</p>
                <h3 className="mt-1.5 flex items-center gap-1.5 text-lg font-semibold text-cloud">{it.t}<ArrowUpRight className="size-4 text-faint transition group-hover:text-cloud" aria-hidden="true" /></h3>
                <p className="mt-1 text-[16px] leading-relaxed text-mist">{it.x}</p>
              </a>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ compare */
function Compare() {
  const rows: [string, boolean | string, boolean | string, boolean | string][] = [
    ["Owner keeps custody of the funds", "Agent holds the key", "Provider holds it", true],
    ["Spending limits the agent can't bypass", false, "Enforced by the provider's servers", "Built into every payment"],
    ["Protected from prompt injection", false, "Depends on the provider", "Optional wallet allowlist"],
    ["Payments hidden from the public", false, false, true],
    ["Private DeFi: swap, lend and earn within your limits", false, false, true],
    ["Quantum-resistant payment proofs", false, false, true],
  ]
  const cell = (v: boolean | string, hi = false) =>
    v === true ? <Check className="mx-auto size-5 text-success" aria-label="Yes" /> : v === false ? <XIcon className="mx-auto size-5 text-faint" aria-label="No" /> : <span className={hi ? "text-cloud" : "text-mist"}>{v}</span>
  return (
    <section className="border-t border-line bg-ink/40 py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="Why Typhoon" title="Private and rule-bound, at the same time." />
        <div data-reveal className="mt-12 overflow-x-auto rounded-2xl border border-line bg-deck/40">
          <table className="w-full min-w-[720px] border-collapse text-left text-[15px]">
            <caption className="sr-only">Typhoon compared with the usual ways to give an agent money</caption>
            <thead>
              <tr className="border-b border-line bg-deck/60 text-[13px] text-faint">
                <th scope="col" className="px-6 py-4 font-medium">What the owner gets</th>
                <th scope="col" className="px-6 py-4 text-center font-medium">Give the agent a wallet key</th>
                <th scope="col" className="px-6 py-4 text-center font-medium">Hosted agent wallet API</th>
                <th scope="col" className="bg-signal/8 px-6 py-4 text-center font-semibold text-cloud"><span className="inline-flex items-center gap-2"><Logo className="size-5" />Typhoon</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([k, a1, b, c]) => (
                <tr key={k} className="border-b border-line transition-colors last:border-b-0 hover:bg-raised/60">
                  <th scope="row" className="px-6 py-4 font-medium text-cloud">{k}</th>
                  <td className="px-6 py-4 text-center">{cell(a1)}</td>
                  <td className="px-6 py-4 text-center">{cell(b)}</td>
                  <td className="bg-signal/8 px-6 py-4 text-center font-medium">{cell(c, true)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ security */
function Security() {
  const items = [
    { icon: ShieldCheck, t: "Rules no one can switch off", d: "Limits don't live on our servers. A payment either fits them or never happens." },
    { icon: Lock, t: "You keep control of the money", d: "Only your wallet holds the keys. Typhoon can never move your funds." },
    { icon: Gauge, t: "Stop an agent instantly", d: "Pause an agent's payments at any moment, and resume when you're ready." },
    { icon: Coins, t: "Hidden in the crowd", d: "Agent payments blend in with every other private payment, so none stands out." },
  ]
  return (
    <section id="security" className="scroll-mt-16 border-t border-line py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="Security and moat" title="An agent that misbehaves still can't break the owner's rules." lede="This is the hard part, and it's what makes Typhoon defensible: limits built into every payment and proven with quantum-resistant STARKs, built by the team behind an audited private payment protocol that earned revenue from its first day." />
        <div data-reveal className="mt-14 flex flex-col gap-5 rounded-2xl border border-signal/30 bg-signal/[0.06] p-7 sm:flex-row sm:items-center">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-signal/15 text-signal"><Atom className="size-6" aria-hidden="true" /></span>
          <div>
            <h3 className="text-xl font-semibold text-cloud">Quantum-resistant by design</h3>
            <p className="mt-1.5 text-[16px] leading-relaxed text-mist">Every payment is proven with a STARK, StarkWare's hash-based proof system, which stays secure against quantum computers. Many privacy tools rely on proofs that quantum computers are expected to break.</p>
          </div>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          {items.map(({ icon: I, t, d: desc }, i) => (
            <div key={t} data-reveal style={d(i)} className="panel lift spot flex gap-5 rounded-2xl p-7">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-steel/12 text-steel"><I className="size-5" aria-hidden="true" /></span>
              <div>
                <h3 className="text-lg font-semibold text-cloud">{t}</h3>
                <p className="mt-1.5 text-[16px] leading-relaxed text-mist">{desc}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="mt-8 max-w-[760px] text-[14px] leading-relaxed text-faint">
          Typhoon's private payment protocol went live after an audit by CODESPECT.
        </p>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ business */
function Business() {
  const segments = [
    { t: "People with personal agents", d: "Crypto users who let an agent trade, earn in DeFi, pay bills or buy services, and want a hard ceiling on what it can spend." },
    { t: "Teams running agent fleets", d: "Companies whose agents pay vendors and APIs, and who can't publish their spending to competitors." },
    { t: "Agent platforms", d: "Products that give every user's agent a private, quantum-resistant wallet with spending limits it can't break." },
  ]
  return (
    <section id="business" className="scroll-mt-16 border-t border-line bg-ink/40 py-20 sm:py-28">
      <Container>
        <div className="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-20">
          <SectionHead eyebrow="Business model" title="We earn on every agent transaction." lede="Each payment, swap or stake an agent makes pays Typhoon a flat fee. Revenue grows with the number of agents and the work they do. No seats to sell." />
          <div data-reveal style={d(1)} className="panel spot self-start rounded-2xl p-8">
            <p className="text-[13px] text-faint">Fee per agent transaction</p>
            <p className="mt-2 text-[56px] leading-none font-semibold text-cloud [font-stretch:112%]"><CountUp to={9.5} decimals={1} /> <span className="text-[24px] text-mist">STRK</span> <span className="text-[16px] font-normal text-faint [font-stretch:100%]">(on Starknet)</span></p>
            <div className="my-7 h-px bg-line" />
            <ul className="grid gap-3 text-[16px] text-mist">
              <li className="flex gap-3"><Check className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />Pay only when your agent transacts. No subscription</li>
              <li className="flex gap-3"><Check className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />One price that covers the network gas and privacy fees</li>
              <li className="flex gap-3"><Check className="mt-1 size-4 shrink-0 text-success" aria-hidden="true" />Paid privately by your agent, like the payment itself</li>
            </ul>
          </div>
        </div>
        <h3 data-reveal className="mt-20 text-[13px] font-semibold tracking-[0.14em] text-faint uppercase">Who it's for</h3>
        <div className="mt-5 grid gap-4 md:grid-cols-3">
          {segments.map((s, i) => (
            <div key={s.t} data-reveal style={d(i)} className="lift spot rounded-2xl border border-line bg-deck/40 p-7 hover:border-line-strong hover:bg-deck">
              <h4 className="text-lg font-semibold text-cloud">{s.t}</h4>
              <p className="mt-2 text-[16px] leading-relaxed text-mist">{s.d}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ traction */
function Traction() {
  const rows = [
    { y: "2024", t: "Typhoon founded", d: "A private payment protocol, founded by Esdras Santos." },
    { y: "2025", t: "$45K grant from the Starknet Foundation", d: "To build private payments." },
    { y: "2025", t: "Audited by CODESPECT", d: "The payment protocol is audited before launch." },
    { y: "2025", t: "Live on mainnet", d: "Earning revenue from day one." },
    { y: "Feb 2026", t: "Private wallets for AI agents", d: "Version 1: agents pay privately, on their own." },
    { y: "Dec 2026", t: "Version 2 launches", d: "Trading guardrails and real-world payments join private wallet transfers." },
    { y: "In progress", t: "EVM chains", d: "Bringing private agent wallets to EVM chains.", next: true },
    { y: "Next", t: "Crypto neobanks", d: "Expanding payment options through crypto neobank partnerships.", next: true },
  ]
  return (
    <section className="border-t border-line py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="Progress" title="Shipping private payments since 2024." />
        <ol data-draw className="tl tl-x relative mt-16 grid gap-10 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px xl:grid-cols-8 xl:gap-5 xl:before:top-[7px] xl:before:right-0 xl:before:bottom-auto xl:before:left-0 xl:before:h-px xl:before:w-auto">
          {rows.map((r, i) => (
            <li key={r.t} data-reveal style={d(i)} className="relative pl-9 xl:pt-10 xl:pl-0">
              <span data-dot style={d(i)} className={"absolute top-0.5 left-0 size-[15px] rounded-full border-2 xl:top-0 " + (r.next ? "border-dashed border-faint bg-bg" : "border-signal bg-bg")} aria-hidden="true" />
              <p className={"font-mono text-[13px] " + (r.next ? "text-faint" : "text-signal")}>{r.y}</p>
              <h3 className="mt-2 text-[17px] leading-snug font-semibold text-cloud">{r.t}</h3>
              <p className="mt-2 text-[14.5px] leading-relaxed text-mist">{r.d}</p>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ team */
function Team() {
  const creds: [string, string][] = [
    ["Galleon Protocol", "Lead Solidity Engineer. Led smart contracts for DeFi, AMM and perpetual futures products."],
    ["Nethermind", "Blockchain engineer intern. Smart contracts, and real-time bots that flag malicious transactions."],
    ["WarpVS", "Created after contributing to Nethermind's Warp. First place at the ScalingX hackathon."],
    ["Starknet Agentic", "Contributor. Built the skill that gives AI agents private Starknet wallets."],
  ]
  return (
    <section id="team" className="scroll-mt-16 border-t border-line bg-ink/40 py-20 sm:py-28">
      <Container>
        <SectionHead eyebrow="Team" title="Built by a protocol engineer who has shipped privacy in production." />
        <div data-reveal className="panel mt-14 grid gap-10 rounded-3xl p-8 sm:p-10 lg:grid-cols-[300px_minmax(0,1fr)]">
          <div className="lg:border-r lg:border-line lg:pr-10">
            <img src="/founder.jpg" alt="Esdras Santos" width={96} height={96} loading="lazy" className="size-24 rounded-2xl object-cover ring-1 ring-line-strong" />
            <h3 className="mt-5 text-2xl font-semibold text-cloud">Esdras Santos</h3>
            <p className="text-mist">Founder · Protocol engineer</p>
            <p className="mt-4 text-[15px] leading-relaxed text-mist">In blockchain since 2022. Founded Typhoon in 2024 and took its private payment protocol from audit to revenue.</p>
            <div className="mt-5 flex gap-2">
              <a href={FOUNDER_GITHUB} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-sm text-cloud hover:bg-raised"><Github className="size-4" />GitHub</a>
              <a href={LINKEDIN} target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line-strong px-3.5 text-sm text-cloud hover:bg-raised"><Linkedin className="size-4" />LinkedIn</a>
            </div>
          </div>
          <dl className="grid content-start gap-x-8 gap-y-7 sm:grid-cols-2">
            {creds.map(([k, v]) => (
              <div key={k}>
                <dt className="flex items-center gap-2 text-[17px] font-semibold text-cloud"><span className="size-1.5 rounded-full bg-signal" aria-hidden="true" />{k}</dt>
                <dd className="mt-1.5 text-[15px] leading-relaxed text-mist">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Container>
    </section>
  )
}

/* ------------------------------------------------------------------ final cta */
function FinalCta() {
  return (
    <section className="relative overflow-hidden border-t border-line py-20 sm:py-28">
      <div className="absolute top-1/2 left-1/2 h-[700px] w-[900px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,var(--glow-steel-soft),transparent)]" aria-hidden="true" />
      <Container className="relative text-center">
        <div data-reveal><StormDial className="mx-auto size-32" tone="text-steel"><Logo className="size-11" /></StormDial></div>
        <h2 data-reveal style={d(1)} className="mx-auto mt-8 max-w-[760px] text-[36px] leading-[1.08] font-semibold text-cloud sm:text-[52px]">The private, quantum-resistant wallet for every AI agent.</h2>
        <p data-reveal style={d(2)} className="mx-auto mt-5 max-w-[560px] text-lg text-mist">Investors and partners: book 30 minutes with the founder.</p>
        <ul className="mx-auto mt-10 grid max-w-[880px] gap-3 text-left sm:grid-cols-3">
          {[
            ["Live demo", "See a private transfer, a blocked swap and a purchase approval."],
            ["Under the hood", "How quantum-resistant proofs enforce the rules and keep funds safe."],
            ["What's next", "Expansion to EVM chains and new payment partners."],
          ].map(([k, v], i) => (
            <li key={k} data-reveal style={d(i + 3)} className="lift rounded-2xl border border-line bg-deck/60 p-5 backdrop-blur hover:border-line-strong">
              <p className="flex items-center gap-2 text-[15px] font-semibold text-cloud"><Check className="size-4 text-success" aria-hidden="true" />{k}</p>
              <p className="mt-1.5 text-[14px] leading-relaxed text-mist">{v}</p>
            </li>
          ))}
        </ul>
        <div data-reveal style={d(6)} className="mt-10 flex flex-wrap justify-center gap-3"><PrimaryCta>Book 30 minutes with the founder</PrimaryCta></div>
      </Container>
    </section>
  )
}

function Footer() {
  return (
    <footer className="border-t border-line py-10">
      <Container className="flex flex-col items-start justify-between gap-4 text-sm text-faint sm:flex-row sm:items-center">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-2.5"><span className="flex items-center gap-2.5"><Logo className="size-6" /><span className="text-mist">Typhoon</span></span><span>Quantum-resistant private wallets for AI agents · © 2026 Typhoon</span></div>
        <div className="flex items-center gap-2.5">
          {[
            { href: X_URL, label: "Typhoon on X", Icon: XLogo },
            { href: GITHUB, label: "GitHub", Icon: Github },
            { href: LINKEDIN, label: "LinkedIn", Icon: Linkedin },
          ].map(({ href, label, Icon }) => (
            <a key={label} href={href} target="_blank" rel="noreferrer" aria-label={label} title={label} className="flex size-10 items-center justify-center rounded-full border border-line-strong text-mist transition hover:border-cloud/40 hover:bg-raised hover:text-cloud">
              <Icon className="size-[17px]" />
            </a>
          ))}
          <a href={CALENDLY} target="_blank" rel="noreferrer" className="ml-1.5 inline-flex h-10 items-center gap-1.5 rounded-full bg-cloud px-4 text-sm font-semibold text-ink transition hover:bg-pop">
            <CalendarDays className="size-4" aria-hidden="true" />Book a call
          </a>
        </div>
      </Container>
    </footer>
  )
}

export default function App() {
  useScrollEffects()
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:rounded-md focus:bg-cloud focus:px-3 focus:py-2 focus:text-ink">Skip to content</a>
      <Nav />
      <main id="main">
        <Hero />
        <Guardrails />
        <Problem />
        <Statement />
        <How />
        <DeFi />
        <WhyNow />
        <Compare />
        <Security />
        <Business />
        <Traction />
        <Team />
        <FinalCta />
      </main>
      <Footer />
    </>
  )
}
