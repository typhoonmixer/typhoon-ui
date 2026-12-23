import type { LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * Page header: the page's title, one plain sentence under it, actions on the right. On phones the
 * actions stay beside the title and the sentence runs the full width under both.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <header
      className={cn(
        "grid grid-cols-1 items-center gap-x-4 gap-y-2 pb-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end lg:pb-6",
        className
      )}
    >
      <h1 className="heading col-start-1 row-start-1 min-w-0 text-[1.625rem] leading-8 text-balance sm:text-[1.875rem] sm:leading-9">
        {title}
      </h1>
      {actions && (
        <div
          className={cn(
            "col-start-1 flex flex-wrap items-center gap-2 sm:col-start-2 sm:row-start-1 sm:justify-end",
            description && "sm:row-span-2"
          )}
        >
          {actions}
        </div>
      )}
      {description && (
        <p className="col-span-2 col-start-1 row-start-2 max-w-[62ch] text-[0.9375rem] leading-6 text-muted-foreground sm:col-span-1">
          {description}
        </p>
      )}
    </header>
  )
}

/** A rounded square holding an icon. Used sparingly: for a row's identity, never as decoration. */
export function IconTile({
  icon: Icon,
  tone = "default",
  className,
}: {
  icon: LucideIcon
  tone?: "default" | "success" | "warning" | "danger" | "brand"
  className?: string
}) {
  const tones = {
    default: "bg-muted text-muted-foreground ring-border",
    success: "bg-success/10 text-success ring-success/20",
    warning: "bg-warning/10 text-warning ring-warning/20",
    danger: "bg-destructive/10 text-destructive ring-destructive/20",
    brand: "bg-signal/10 text-signal ring-signal/20",
  }
  return (
    <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset", tones[tone], className)}>
      <Icon className="size-[1.0625rem]" aria-hidden />
    </span>
  )
}

/** A panel with a title, a short description, actions, and its content. */
export function Section({
  title,
  description,
  aside,
  actions,
  tone = "default",
  children,
  className,
  bodyClassName,
  id,
}: {
  title: React.ReactNode
  description?: React.ReactNode
  aside?: React.ReactNode
  actions?: React.ReactNode
  tone?: "default" | "danger"
  children: React.ReactNode
  className?: string
  bodyClassName?: string
  id?: string
}) {
  return (
    <section
      id={id}
      aria-labelledby={id ? `${id}-title` : undefined}
      className={cn(
        "surface scroll-mt-20 overflow-hidden",
        tone === "danger" && "shadow-[0_0_0_1px_color-mix(in_oklab,var(--destructive)_30%,transparent)]",
        className
      )}
    >
      <div className="flex flex-col gap-3 px-5 pt-5 sm:flex-row sm:items-start sm:justify-between sm:px-6 sm:pt-6">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id={id ? `${id}-title` : undefined} className={cn("heading text-[1.0625rem] leading-6", tone === "danger" && "text-destructive")}>
            {title}
          </h2>
          {description && <p className="max-w-[66ch] text-sm text-muted-foreground">{description}</p>}
          {aside && <div className="pt-2">{aside}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className={cn("min-w-0 px-5 pt-5 pb-5 sm:px-6 sm:pb-6", bodyClassName)}>{children}</div>
    </section>
  )
}

/** Key/value list: label left, value right, divided rows. */
export function Ledger({ rows, className }: { rows: [React.ReactNode, React.ReactNode][]; className?: string }) {
  return (
    <dl className={cn("flex flex-col", className)}>
      {rows.map(([k, v], i) => (
        <div key={i} className="flex min-h-11 items-center justify-between gap-4 border-b py-2.5 last:border-b-0">
          <dt className="shrink-0 text-sm text-muted-foreground">{k}</dt>
          <dd className="num flex min-w-0 items-center justify-end text-right text-sm font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A key figure: small label, the number, a hint. */
export function Figure({
  value,
  label,
  hint,
  className,
}: {
  value: React.ReactNode
  label: string
  hint?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <span className="text-[0.8125rem] text-muted-foreground">{label}</span>
      <span className="heading text-2xl leading-8 wrap-anywhere tabular-nums">{value}</span>
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </div>
  )
}

/** A figure on its own panel. */
export function StatCard({
  icon: Icon,
  label,
  value,
  hint,
  tone = "default",
  className,
}: {
  icon?: LucideIcon
  label: string
  value: React.ReactNode
  hint?: React.ReactNode
  tone?: "default" | "success" | "warning" | "danger" | "brand"
  className?: string
}) {
  const dot = {
    default: "text-faint",
    success: "text-success",
    warning: "text-warning",
    danger: "text-destructive",
    brand: "text-signal",
  }[tone]
  return (
    <div className={cn("surface flex min-w-0 flex-col gap-2 p-5", className)}>
      <span className="flex items-center gap-2 text-[0.8125rem] text-muted-foreground">
        {Icon && <Icon className={cn("size-4 shrink-0", dot)} aria-hidden />}
        {label}
      </span>
      <span className="heading text-2xl leading-8 wrap-anywhere tabular-nums">{value}</span>
      {hint && <span className="text-xs leading-relaxed text-muted-foreground">{hint}</span>}
    </div>
  )
}

/** Raised panel for focused content. */
export function Panel({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("surface", className)} {...props} />
}

/**
 * One setting, as a card: what it is and its current state above, a footer strip with a short note
 * on the left and the action on the right (the action always sits in the same place).
 */
export function SettingCard({
  id,
  title,
  description,
  children,
  note,
  action,
  tone = "default",
  level = 3,
  className,
}: {
  id?: string
  title: React.ReactNode
  description?: React.ReactNode
  children?: React.ReactNode
  note?: React.ReactNode
  action?: React.ReactNode
  tone?: "default" | "danger"
  /** The heading level in the page's outline: 2 directly under the page title, 3 under a section. */
  level?: 2 | 3
  className?: string
}) {
  const danger = tone === "danger"
  const Heading = level === 2 ? "h2" : "h3"
  return (
    <section
      id={id}
      aria-labelledby={id ? `${id}-title` : undefined}
      className={cn(
        "surface scroll-mt-20 overflow-hidden",
        danger && "shadow-[0_0_0_1px_color-mix(in_oklab,var(--destructive)_32%,transparent)]",
        className
      )}
    >
      <div className="flex flex-col gap-4 p-5 sm:p-6">
        <div className="flex min-w-0 flex-col gap-1">
          <Heading id={id ? `${id}-title` : undefined} className="heading text-base leading-6">
            {title}
          </Heading>
          {description && <p className="max-w-[68ch] text-sm leading-relaxed text-muted-foreground">{description}</p>}
        </div>
        {children}
      </div>
      {(note || action) && (
        <div
          className={cn(
            "flex flex-col gap-3 border-t px-5 py-3 sm:min-h-14 sm:flex-row sm:items-center sm:justify-between sm:px-6",
            danger ? "border-destructive/20 bg-destructive/[0.04]" : "bg-muted/35"
          )}
        >
          <div className="text-[0.8125rem] leading-relaxed text-muted-foreground">{note}</div>
          {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
    </section>
  )
}

/** A numbered sequence joined by a thin line: what happens, in order. */
export function Steps({
  items,
  className,
}: {
  items: { title: React.ReactNode; body?: React.ReactNode; extra?: React.ReactNode }[]
  className?: string
}) {
  return (
    <ol className={cn("flex flex-col", className)}>
      {items.map((it, i) => (
        <li key={i} className="relative flex gap-3 pb-5 last:pb-0">
          {i < items.length - 1 && <span className="absolute top-7 bottom-1 left-3 w-px bg-border" aria-hidden />}
          <span className="num flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground ring-1 ring-border ring-inset">
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-col gap-0.5 pt-0.5">
            <span className="text-sm font-medium">{it.title}</span>
            {it.body && <span className="max-w-[62ch] text-[0.8125rem] leading-relaxed text-muted-foreground">{it.body}</span>}
            {it.extra}
          </div>
        </li>
      ))}
    </ol>
  )
}
