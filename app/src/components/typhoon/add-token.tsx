import { useEffect, useState, type ReactNode } from "react"
import { MAX_TOKEN_RULES } from "../../lib/typhoon/core/index.ts"

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { hex } from "@/lib/typhoon/format"
import { knownTokens } from "@/lib/typhoon/networks"
import { useTyphoon } from "@/lib/typhoon/store"
import { cn } from "@/lib/utils"

export const ADDRESS_TO_LOOK_UP = /^0x[0-9a-fA-F]{40,64}$/

function tokenQueryMatches(
  k: { symbol: string; name?: string; address: bigint },
  q: string
): boolean {
  const s = q.trim().toLowerCase()
  if (!s) return true
  if (k.symbol.toLowerCase().includes(s)) return true
  if (k.name?.toLowerCase().includes(s)) return true
  return `0x${k.address.toString(16)}`.includes(s.replace(/^0x/, ""))
}

/** Search the named list, or paste any token's address, and add only that token. */
export function AddToken({
  who,
  used,
  disabled,
  onAdd,
  id = "add-token",
  fullHint,
}: {
  who: string
  used: (address: bigint) => boolean
  disabled: boolean
  onAdd: (token: string) => void
  /** The field's id (two pickers on one page). */
  id?: string
  /** What the hint says once the list is full. */
  fullHint?: string
}) {
  const t = useTyphoon()
  const known = knownTokens(t.settings.chainId, t.settings.registry)
  const [q, setQ] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const address = q.trim()
  const isAddr = ADDRESS_TO_LOOK_UP.test(address)
  const { lookupToken } = t
  useEffect(() => {
    if (!isAddr) return
    const timer = setTimeout(() => lookupToken(address), 350)
    return () => clearTimeout(timer)
  }, [isAddr, address, lookupToken])
  const l = isAddr ? t.tokenLookup(address) : undefined
  let already = false
  if (isAddr) {
    try {
      already = used(BigInt(address))
    } catch {
      already = false
    }
  }
  const listed = known.filter(
    (k) => !used(k.address) && tokenQueryMatches(k, q)
  )
  const add = (token: string) => {
    onAdd(token)
    setQ("")
    setOpen(false)
    setActive(-1)
  }
  // What the list offers, in order: matching named tokens, then the pasted address.
  const options: { key: string; label: ReactNode; pick: () => void; disabled?: boolean }[] = [
    ...listed.map((k) => ({
      key: k.symbol,
      label: (
        <>
          <span className="font-medium">{k.symbol}</span>
          {k.name && <span className="text-muted-foreground">{k.name}</span>}
        </>
      ),
      pick: () => add(hex(k.address)),
    })),
    ...(isAddr && !already
      ? [
          {
            key: "address",
            label: <>Add {l?.state === "ok" ? (l.symbol ?? "this token") : "this token"}</>,
            pick: () => add(address),
            disabled: l?.state === "error",
          },
        ]
      : []),
  ]
  const shown = open && !disabled
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      setOpen(true)
      if (!options.length) return
      const step = e.key === "ArrowDown" ? 1 : -1
      setActive((i) => (i < 0 ? (step > 0 ? 0 : options.length - 1) : (i + step + options.length) % options.length))
    } else if (e.key === "Enter" && shown) {
      // The highlighted option, or the pasted address when it is the only thing to add.
      const o = options[active] ?? (isAddr && options.length === 1 ? options[0] : undefined)
      if (o && !o.disabled) {
        e.preventDefault()
        o.pick()
      }
    } else if (e.key === "Escape" && shown) {
      e.preventDefault()
      setOpen(false)
      setActive(-1)
    }
  }
  useEffect(() => {
    if (active >= 0) document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: "nearest" })
  }, [active, id])
  const hint = disabled
    ? (fullHint ?? `${who} can have limits for up to ${MAX_TOKEN_RULES}\u00a0tokens.`)
    : already
      ? "You already added this token."
      : isAddr && (l?.state === "loading" || l === undefined)
        ? "Reading the token…"
        : isAddr && l?.state === "ok"
          ? `Found ${l.symbol ?? "the token"}.`
          : isAddr && l?.state === "error"
            ? "We couldn’t read this token. Check the address is a token on this network."
            : "Search the list, or paste any token’s address."
  return (
    <div className="relative flex flex-col gap-2 pt-4">
      <Field>
        <FieldLabel htmlFor={id}>Add a token</FieldLabel>
        <div className="relative">
          <Input
            id={id}
            name={id}
            role="combobox"
            aria-expanded={shown}
            aria-controls={shown && options.length ? `${id}-list` : undefined}
            aria-autocomplete="list"
            aria-activedescendant={shown && active >= 0 ? `${id}-opt-${active}` : undefined}
            aria-describedby={`${id}-hint`}
            value={q}
            placeholder="Search a token, or paste its address…"
            disabled={disabled}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setQ(e.target.value)
              setOpen(true)
              setActive(-1)
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              setOpen(false)
              setActive(-1)
            }}
            onKeyDown={onKeyDown}
          />
          {shown && (
            // Clicks inside keep focus in the input, so the list stays open while you pick. Not a
            // tab stop: Tab leaves the search for the next field (the arrows move in the list).
            <div
              tabIndex={-1}
              className="absolute top-full z-20 mt-1 max-h-64 w-full overflow-auto overscroll-contain rounded-lg border bg-popover p-1 shadow-md"
              onMouseDown={(e) => e.preventDefault()}
            >
              {options.length > 0 && (
                <ul id={`${id}-list`} role="listbox" aria-label="Tokens">
                  {options.map((o, i) => (
                    <li
                      key={o.key}
                      id={`${id}-opt-${i}`}
                      role="option"
                      aria-selected={i === active}
                      aria-disabled={o.disabled || undefined}
                      className={cn(
                        "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm",
                        i === active && "bg-accent",
                        o.disabled && "cursor-not-allowed opacity-50"
                      )}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => !o.disabled && o.pick()}
                    >
                      {o.label}
                    </li>
                  ))}
                </ul>
              )}
              {!isAddr && listed.length === 0 && (
                <p className="px-2 py-1.5 text-sm text-muted-foreground">
                  {q.trim()
                    ? "No matching token in the list. Paste its address to add it."
                    : "Type to search, or paste a token’s address."}
                </p>
              )}
            </div>
          )}
        </div>
        <FieldDescription id={`${id}-hint`} aria-live="polite">
          {hint}
        </FieldDescription>
      </Field>
    </div>
  )
}
