import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { MAX_TOKEN_RULES } from "../../lib/typhoon/core/index.ts"

import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { hex } from "@/lib/typhoon/format"
import { knownTokens, type KnownToken } from "@/lib/typhoon/networks"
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

type Place = { left: number; width: number; top?: number; bottom?: number; maxHeight: number }

/** Where the list goes: fixed to the viewport under the input, or above it when there is more room there. */
function placeFor(el: HTMLElement): Place {
  const r = el.getBoundingClientRect()
  const gap = 4
  const margin = 8
  const below = window.innerHeight - r.bottom - gap - margin
  const above = r.top - gap - margin
  const up = below < 200 && above > below
  const maxHeight = Math.max(96, Math.min(256, up ? above : below))
  return up
    ? { left: r.left, width: r.width, bottom: window.innerHeight - r.top + gap, maxHeight }
    : { left: r.left, width: r.width, top: r.bottom + gap, maxHeight }
}

/** Search the named list, or paste any token's address, and add only that token. */
export function AddToken({
  who,
  used,
  disabled,
  onAdd,
  id = "add-token",
  fullHint,
  tokens,
  excluded,
}: {
  who: string
  used: (address: bigint) => boolean
  disabled: boolean
  onAdd: (token: string) => void
  /** The field's id (two pickers on one page). */
  id?: string
  /** What the hint says once the list is full. */
  fullHint?: string
  /** The tokens offered by name (this network's known tokens when not given). */
  tokens?: readonly KnownToken[]
  /** A token this picker never adds, from the list or pasted, with the hint that says why. */
  excluded?: { is: (address: bigint) => boolean; hint: string }
}) {
  const t = useTyphoon()
  const known = tokens ?? knownTokens(t.settings.chainId, t.settings.registry)
  const [q, setQ] = useState("")
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const [place, setPlace] = useState<Place | null>(null)
  const anchor = useRef<HTMLDivElement>(null)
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
  let blocked = false
  if (isAddr) {
    try {
      const a = BigInt(address)
      already = used(a)
      blocked = excluded?.is(a) ?? false
    } catch {
      already = false
      blocked = false
    }
  }
  const isExcluded = (a: bigint) => excluded?.is(a) ?? false
  const listed = known.filter(
    (k) => !used(k.address) && !isExcluded(k.address) && tokenQueryMatches(k, q)
  )
  const add = (token: string) => {
    try {
      if (isExcluded(BigInt(token.trim()))) return
    } catch {
      return
    }
    onAdd(token)
    setQ("")
    setOpen(false)
    setActive(-1)
  }
  // A pasted address is offered unless it is already on the list, left out by this picker, or one
  // the list already offers by name.
  const pastedListed =
    isAddr &&
    listed.some((k) => {
      try {
        return k.address === BigInt(address)
      } catch {
        return false
      }
    })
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
    ...(isAddr && !already && !blocked && !pastedListed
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
    } else if (e.key === "Tab") {
      setOpen(false)
      setActive(-1)
    }
  }
  useEffect(() => {
    if (active >= 0) document.getElementById(`${id}-opt-${active}`)?.scrollIntoView({ block: "nearest" })
  }, [active, id])
  // The list is drawn on the page itself (a portal), so no card's edge can cut it off. It follows
  // the input while the page or anything around it scrolls, or the window is resized.
  useLayoutEffect(() => {
    if (!shown) return
    const update = () => {
      if (anchor.current) setPlace(placeFor(anchor.current))
    }
    update()
    window.addEventListener("scroll", update, true)
    window.addEventListener("resize", update)
    return () => {
      window.removeEventListener("scroll", update, true)
      window.removeEventListener("resize", update)
    }
  }, [shown])
  const hint = disabled
    ? (fullHint ?? `${who} can have limits for up to ${MAX_TOKEN_RULES}\u00a0tokens.`)
    : blocked && excluded
      ? excluded.hint
      : already
        ? "You already added this token."
        : isAddr && (l?.state === "loading" || l === undefined)
          ? "Reading the token…"
          : isAddr && l?.state === "ok"
            ? `Found ${l.symbol ?? "the token"}.`
            : isAddr && l?.state === "error"
              ? "We couldn’t read this token. Check the address is a token on this network."
              : "Search the list, or paste any token’s address."
  const style: CSSProperties | undefined = place
    ? {
        position: "fixed",
        left: place.left,
        width: place.width,
        top: place.top,
        bottom: place.bottom,
        maxHeight: place.maxHeight,
      }
    : undefined
  return (
    <div className="relative flex flex-col gap-2 pt-4">
      <Field>
        <FieldLabel htmlFor={id}>Add a token</FieldLabel>
        <div className="relative" ref={anchor}>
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
          {shown &&
            place &&
            createPortal(
              // Clicks inside keep focus in the input, so the list stays open while you pick. Not a
              // tab stop: Tab leaves the search for the next field (the arrows move in the list).
              <div
                tabIndex={-1}
                style={style}
                className="z-50 overflow-auto overscroll-contain rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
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
                {isAddr && blocked && excluded && options.length === 0 && (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">{excluded.hint}</p>
                )}
              </div>,
              document.body
            )}
        </div>
        <FieldDescription id={`${id}-hint`} aria-live="polite">
          {hint}
        </FieldDescription>
      </Field>
    </div>
  )
}
