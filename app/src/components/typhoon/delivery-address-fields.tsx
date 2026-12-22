import { useEffect, useRef, useState } from "react"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  type DeliveryAddressFields as Fields,
  formatDeliveryAddress,
  parseDeliveryAddress,
} from "@/lib/typhoon/address"
import { useTyphoon } from "@/lib/typhoon/store"

type Key = keyof Fields

const FIELDS: { key: Key; label: string; autoComplete: string; placeholder?: string; wide?: boolean }[] = [
  { key: "fullName", label: "Full name", autoComplete: "shipping name", wide: true },
  { key: "street", label: "Street address", autoComplete: "shipping address-line1" },
  { key: "apt", label: "Apt, suite, unit (optional)", autoComplete: "shipping address-line2" },
  { key: "city", label: "City", autoComplete: "shipping address-level2" },
  { key: "state", label: "State / Province", autoComplete: "shipping address-level1" },
  { key: "postalCode", label: "Postal / ZIP code", autoComplete: "shipping postal-code" },
  { key: "country", label: "Country", autoComplete: "shipping country-name" },
]

/**
 * The delivery address as separate fields. What the owner types stays in these fields as typed
 * (spaces included); the draft keeps the same address as one multi-line string, which is what gets
 * saved. When the draft's address changes from outside (saved rules loaded, another agent, undo),
 * the fields are read from it again.
 */
export function DeliveryAddressFields() {
  const t = useTyphoon()
  const raw = t.session.draft.deliveryAddress ?? ""
  const [fields, setFields] = useState<Fields>(() => parseDeliveryAddress(raw))
  // The draft string these fields produced (or were read from).
  const synced = useRef(raw)

  useEffect(() => {
    if (raw === synced.current) return
    synced.current = raw
    setFields(parseDeliveryAddress(raw))
  }, [raw])

  const change = (key: Key, value: string) => {
    const next = { ...fields, [key]: value }
    setFields(next)
    const formatted = formatDeliveryAddress(next)
    synced.current = formatted
    if (formatted !== raw) t.updateDraft((x) => void (x.deliveryAddress = formatted))
  }

  return (
    <div role="group" aria-labelledby="delivery-address-label" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <span id="delivery-address-label" className="text-sm leading-snug font-medium">
          Delivery address
        </span>
        <FieldDescription>Things it buys are sent only here.</FieldDescription>
      </div>
      <FieldGroup className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <Field key={f.key} className={f.wide ? "sm:col-span-2" : undefined}>
            <FieldLabel htmlFor={`delivery-${f.key}`}>{f.label}</FieldLabel>
            <Input
              id={`delivery-${f.key}`}
              name={`delivery-${f.key}`}
              value={fields[f.key]}
              placeholder={f.placeholder}
              autoComplete={f.autoComplete}
              onChange={(e) => change(f.key, e.target.value)}
            />
          </Field>
        ))}
      </FieldGroup>
    </div>
  )
}
