// The delivery address in Guardrails is edited as separate fields (name, street, apt, city, state,
// postal code, country), but it is still saved as one human-readable multi-line string
// (`Draft.deliveryAddress`, `ShoppingProfile.deliveryAddress`, the encrypted profile word `a`).
// The agent (`typhoon-agent profile`, `card show`) and the approval screen read that string as is,
// so the wire format and the agent need no change.
//
// Format (empty parts and empty lines are left out):
//   Full name
//   Street address
//   Apt, suite, unit
//   City, State Postal      ("San Francisco, CA 94105", "London SW1A 1AA" without a state)
//   Country
//
// Addresses saved before the fields existed were typed freely, so parsing is best effort. Any line
// it cannot place goes into the closest field, never dropped, so no saved text is lost.

export interface DeliveryAddressFields {
  fullName: string
  street: string
  /** Apt, suite, unit (optional). */
  apt: string
  city: string
  /** State / Province. */
  state: string
  /** Postal / ZIP code. */
  postalCode: string
  country: string
}

export const EMPTY_DELIVERY_ADDRESS: Readonly<DeliveryAddressFields> = Object.freeze({
  fullName: "",
  street: "",
  apt: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
})

/** One line: line breaks become spaces, runs of spaces become one, ends trimmed. */
const oneLine = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ").trim()

const APT_START =
  /^(?:(?:apt|apartment|appt|suite|ste|unit|flat|floor|fl|room|rm|bldg|building|bloco|apto|depto|dept|door|casa|piso)\b\.?|#|n[ºo°]\s*\d)/i

const STREET_WORD =
  /\b(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|way|court|ct|place|pl|square|sq|terrace|highway|hwy|parkway|pkwy|alley|circle|cir|rua|avenida|av|calle|strasse|straße|str|rue|via|viale|piazza|ulitsa|ul|straat|weg|chome)\b\.?/i

const COUNTRIES = new Set(
  [
    "united states", "united states of america", "usa", "us", "u.s.", "u.s.a.", "america",
    "canada", "mexico", "méxico", "brazil", "brasil", "argentina", "chile", "colombia", "peru", "perú",
    "uruguay", "paraguay", "ecuador", "bolivia", "venezuela", "costa rica", "panama", "guatemala",
    "united kingdom", "uk", "u.k.", "great britain", "england", "scotland", "wales", "northern ireland",
    "ireland", "france", "germany", "deutschland", "spain", "españa", "portugal", "italy", "italia",
    "netherlands", "the netherlands", "belgium", "luxembourg", "switzerland", "austria", "denmark",
    "sweden", "norway", "finland", "iceland", "poland", "czechia", "czech republic", "slovakia",
    "hungary", "romania", "bulgaria", "greece", "croatia", "slovenia", "serbia", "estonia", "latvia",
    "lithuania", "ukraine", "turkey", "türkiye", "cyprus", "malta", "russia",
    "australia", "new zealand", "japan", "china", "hong kong", "taiwan", "south korea", "korea",
    "singapore", "malaysia", "indonesia", "thailand", "vietnam", "philippines", "india", "pakistan",
    "bangladesh", "sri lanka", "israel", "united arab emirates", "uae", "saudi arabia", "qatar",
    "kuwait", "bahrain", "oman", "jordan", "lebanon", "egypt", "morocco", "south africa", "nigeria",
    "kenya", "ghana",
  ].map((c) => c.toLowerCase())
)

// Postal codes: digits with optional letters, spaces or hyphens ("94105", "94105-1234", "01310-100",
// "SW1A 1AA", "K1A 0B1", "10115").
const POSTAL_CHARS = /^[A-Za-z0-9][A-Za-z0-9 -]{1,10}$/
const isPostal = (s: string): boolean => {
  const t = s.trim()
  if (!POSTAL_CHARS.test(t) || !/\d/.test(t)) return false
  // Digits only: at least 3 ("101", "94105"). With letters (UK, Canada): at least one digit.
  return /[A-Za-z]/.test(t) || t.replace(/\D/g, "").length >= 3
}

const isCountry = (s: string): boolean => COUNTRIES.has(s.trim().toLowerCase().replace(/\.$/, ""))

const looksLikeStreet = (s: string): boolean => /^\d/.test(s.trim()) || STREET_WORD.test(s)

/** The city, state and postal code line. */
export function formatLocality(f: Pick<DeliveryAddressFields, "city" | "state" | "postalCode">): string {
  const city = oneLine(f.city)
  const state = oneLine(f.state)
  const postal = oneLine(f.postalCode)
  const tail = [state, postal].filter(Boolean).join(" ")
  if (city && tail) return state ? city + ", " + tail : city + " " + tail
  if (city) return city
  // No city: a leading comma keeps a state from reading as a city (", CA 94105").
  if (state) return ", " + tail
  return tail
}

/** The fields as one natural multi-line address ("" when every field is empty). */
export function formatDeliveryAddress(f: Partial<DeliveryAddressFields>): string {
  const city = oneLine(f.city)
  const locality = formatLocality({ city: f.city ?? "", state: f.state ?? "", postalCode: f.postalCode ?? "" })
  // A city with no state or postal code, on a line with other lines or alone, would read like a
  // name or a street; a trailing comma marks it as the city ("San Francisco,").
  const markedLocality =
    city && locality === city && !oneLine(f.street)
      ? city + ","
      : locality
  const lines = [
    oneLine(f.fullName),
    oneLine(f.street),
    oneLine(f.apt),
    markedLocality,
    oneLine(f.country),
  ].filter(Boolean)
  return lines.join("\n")
}

/** Splits a city, state and postal code line into its parts. */
export function parseLocality(line: string): Pick<DeliveryAddressFields, "city" | "state" | "postalCode"> {
  const out = { city: "", state: "", postalCode: "" }
  let s = oneLine(line)
  if (!s) return out

  // ", CA 94105": no city.
  if (s.startsWith(",")) {
    const tail = s.replace(/^,+\s*/, "").trim()
    if (!tail) return out
    const split = splitTrailingPostal(tail)
    if (isPostal(tail) && /^\d[\d -]*$/.test(tail)) out.postalCode = tail
    else if (split) {
      out.state = split.head
      out.postalCode = split.postal
    } else out.state = tail
    return out
  }

  // "City, ST 94105" / "City, State" / "City, 94105" / "City, State, 94105"
  const commas = s.split(",").map((p) => p.trim())
  if (commas.length > 1 && commas[0]) {
    out.city = commas[0]
    const rest = commas.slice(1).filter(Boolean)
    if (rest.length >= 2 && isPostal(rest[rest.length - 1])) {
      out.postalCode = rest.pop()!
      out.state = rest.join(", ")
      return out
    }
    const tail = rest.join(", ")
    if (!tail) return out
    if (isPostal(tail) && !/^[A-Za-z]{2,}\s/.test(tail)) {
      out.postalCode = tail
      return out
    }
    const split = splitTrailingPostal(tail)
    if (split) {
      out.state = split.head
      out.postalCode = split.postal
    } else out.state = tail
    return out
  }
  s = s.replace(/,+$/, "").trim()

  // No comma: "London SW1A 1AA", "Berlin 10115", "San Francisco CA 94105".
  if (isPostal(s) && /^\d[\d -]*$/.test(s)) {
    out.postalCode = s
    return out
  }
  const split = splitTrailingPostal(s)
  if (split) {
    out.postalCode = split.postal
    const head = split.head
    // "San Francisco CA 94105": a short uppercase state code before a numeric ZIP.
    const m = /^(.*\S)\s+([A-Z]{2})$/.exec(head)
    if (m && /^\d{5}(-\d{4})?$/.test(split.postal)) {
      out.city = m[1]
      out.state = m[2]
    } else out.city = head
    return out
  }
  out.city = s
  return out
}

/** "London SW1A 1AA" -> head "London", postal "SW1A 1AA"; undefined when no postal code ends it. */
function splitTrailingPostal(s: string): { head: string; postal: string } | undefined {
  const tokens = s.split(" ")
  for (const n of [3, 2, 1]) {
    if (tokens.length <= n) continue
    const postal = tokens.slice(-n).join(" ")
    if (!isPostal(postal)) continue
    // One token: needs a digit. Several: a UK/CA style code with letters, or digits only.
    if (n > 1 && !/[A-Za-z]/.test(postal) && !/^\d+$/.test(postal)) continue
    if (n === 1 && !/\d/.test(postal)) continue
    // Don't take a bare house number at the end of a street ("Baker Street 221").
    const head = tokens.slice(0, -n).join(" ")
    if (looksLikeStreet(head) && /^\d+[A-Za-z]?$/.test(postal) && postal.length <= 4) continue
    return { head, postal }
  }
  return undefined
}

const isLocalityLike = (line: string): boolean => {
  if (APT_START.test(line) || isCountry(line)) return false
  if (line.includes(",")) return true
  const l = parseLocality(line)
  return Boolean(l.postalCode)
}

/**
 * A saved delivery address (structured or typed freely before) as fields. Nothing is dropped: a
 * line that fits no field is appended to the closest one.
 */
export function parseDeliveryAddress(raw: string | undefined): DeliveryAddressFields {
  const f: DeliveryAddressFields = { ...EMPTY_DELIVERY_ADDRESS }
  if (/^\s*,/.test(raw ?? "") && !(raw ?? "").includes("\n")) {
    Object.assign(f, parseLocality(oneLine(raw)))
    return f
  }
  // A single line ending with a comma is a city on its own (see formatDeliveryAddress).
  if (/^[^,\n]+,\s*$/.test(raw ?? "")) {
    f.city = oneLine((raw ?? "").replace(/,\s*$/, ""))
    return f
  }
  const lines = (raw ?? "")
    .split(/\r?\n/)
    .map(oneLine)
    .filter(Boolean)
  if (!lines.length) return f

  const add = (key: keyof DeliveryAddressFields, text: string, sep = ", ") => {
    f[key] = f[key] ? f[key] + sep + text : text
  }

  if (lines.length === 1) {
    const only = lines[0]
    if (only.includes(",")) {
      // "Jane Doe, 1 Market Street, San Francisco, CA 94105, USA" or "1 Market Street, Springfield"
      parseCommaLine(only, f)
    } else if (APT_START.test(only)) f.apt = only
    else if (/^\d[\d -]*$/.test(only) && isPostal(only)) f.postalCode = only
    else if (looksLikeStreet(only)) f.street = only
    else if (isCountry(only)) f.country = only
    else if (splitTrailingPostal(only) && isLocalityLike(only)) Object.assign(f, parseLocality(only))
    else f.fullName = only
    return f
  }

  const rest = [...lines]

  // Country: a known country on the last line.
  if (rest.length >= 2 && isCountry(rest[rest.length - 1])) f.country = rest.pop()!

  // Apt: the first line that starts like one.
  const aptAt = rest.findIndex((l) => APT_START.test(l))
  if (aptAt >= 0 && (aptAt > 0 || rest.length > 1 || f.country)) f.apt = rest.splice(aptAt, 1)[0]

  // Locality: the last line that looks like "City, State ZIP" or ends with a postal code.
  let localityAt = -1
  for (let i = rest.length - 1; i >= 0; i--) {
    if (i === 0 && rest.length > 1 && !rest[0].includes(",")) break
    if (isLocalityLike(rest[i])) {
      localityAt = i
      break
    }
  }
  if (localityAt < 0 && rest.length >= 3) localityAt = rest.length - 1
  if (localityAt < 0 && rest.length === 2 && !looksLikeStreet(rest[1]) && looksLikeStreet(rest[0])) localityAt = 1

  // Only the locality (and maybe a country) was saved: "Toronto, ON M5V 2T6\nCanada".
  if (localityAt < 0 && rest.length === 1 && (rest[0].includes(",") || isLocalityLike(rest[0])) && (f.country || f.apt)) {
    localityAt = 0
  }

  let head: string[]
  let tail: string[] = []
  if (localityAt >= 0) {
    Object.assign(f, parseLocality(rest[localityAt]))
    head = rest.slice(0, localityAt)
    tail = rest.slice(localityAt + 1)
  } else {
    head = rest
  }

  // Lines before the locality: name, then street, then anything else.
  if (head.length === 1) {
    if (looksLikeStreet(head[0]) && (localityAt >= 0 || f.country)) f.street = head[0]
    else if (looksLikeStreet(head[0]) && !f.street) f.street = head[0]
    else f.fullName = head[0]
  } else if (head.length >= 2) {
    // "1 Market Street" first with no name, when a name would not fit the shape.
    if (looksLikeStreet(head[0]) && !looksLikeStreet(head[1]) && head.length === 2 && APT_START.test(head[1])) {
      f.street = head[0]
      f.apt = f.apt ? head[1] + ", " + f.apt : head[1]
    } else {
      f.fullName = head[0]
      f.street = head[1]
      for (const extra of head.slice(2)) {
        if (!f.apt && (APT_START.test(extra) || extra.length <= 12)) f.apt = extra
        else add("street", extra)
      }
    }
  }

  // Lines after the locality and before a country: usually the country, written unusually.
  for (const t of tail) {
    if (!f.country) f.country = t
    else add("country", t)
  }
  return f
}

/** One comma-separated line. */
function parseCommaLine(line: string, f: DeliveryAddressFields): void {
  const parts = line.split(",").map(oneLine).filter(Boolean)
  if (parts.length >= 2 && isCountry(parts[parts.length - 1])) f.country = parts.pop()!
  const streetAt = parts.findIndex((p) => looksLikeStreet(p))
  if (streetAt > 0) {
    f.fullName = parts.slice(0, streetAt).join(", ")
  }
  if (streetAt >= 0) {
    f.street = parts[streetAt]
    const after = parts.slice(streetAt + 1)
    const aptAt = after.findIndex((p) => APT_START.test(p))
    if (aptAt >= 0) f.apt = after.splice(aptAt, 1)[0]
    if (after.length) Object.assign(f, parseLocality(after.join(", ")))
    return
  }
  if (parts.length === 2 && !looksLikeStreet(parts[0])) {
    // "San Francisco, CA"
    Object.assign(f, parseLocality(line))
    return
  }
  f.street = parts.join(", ")
}

/** True when two sets of fields hold the same text, ignoring spacing. */
export function sameDeliveryAddressFields(a: Partial<DeliveryAddressFields>, b: Partial<DeliveryAddressFields>): boolean {
  return (Object.keys(EMPTY_DELIVERY_ADDRESS) as (keyof DeliveryAddressFields)[]).every(
    (k) => oneLine(a[k]) === oneLine(b[k])
  )
}
