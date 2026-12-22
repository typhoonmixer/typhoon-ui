// Structured delivery address fields in Guardrails: formatting to the one saved multi-line string,
// reading it back, and reading addresses saved before the fields existed.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

import {
  type DeliveryAddressFields,
  EMPTY_DELIVERY_ADDRESS,
  formatDeliveryAddress,
  parseDeliveryAddress,
  parseLocality,
  sameDeliveryAddressFields,
} from "../src/lib/typhoon/address.ts"
import { encryptContactsWords, openContactsWords } from "../src/lib/typhoon/core/contacts.ts"
import { MAX_PROFILE_WORDS } from "../src/lib/typhoon/core/constants.ts"

const fields = (p: Partial<DeliveryAddressFields>): DeliveryAddressFields => ({ ...EMPTY_DELIVERY_ADDRESS, ...p })

const US_APT = fields({
  fullName: "Jane Doe",
  street: "1 Market Street",
  apt: "Apt 4B",
  city: "San Francisco",
  state: "CA",
  postalCode: "94105",
  country: "United States",
})
const US = fields({ ...US_APT, apt: "" })
const UK = fields({
  fullName: "Oliver Smith",
  street: "10 Downing Street",
  city: "London",
  postalCode: "SW1A 1AA",
  country: "United Kingdom",
})
const BR = fields({
  fullName: "Ana Silva",
  street: "Rua Augusta 100",
  apt: "Apto 12",
  city: "São Paulo",
  state: "SP",
  postalCode: "01305-000",
  country: "Brazil",
})

test("formats a natural multi-line address", () => {
  assert.equal(
    formatDeliveryAddress(US_APT),
    "Jane Doe\n1 Market Street\nApt 4B\nSan Francisco, CA 94105\nUnited States"
  )
  assert.equal(formatDeliveryAddress(US), "Jane Doe\n1 Market Street\nSan Francisco, CA 94105\nUnited States")
  assert.equal(formatDeliveryAddress(UK), "Oliver Smith\n10 Downing Street\nLondon SW1A 1AA\nUnited Kingdom")
  assert.equal(
    formatDeliveryAddress(BR),
    "Ana Silva\nRua Augusta 100\nApto 12\nSão Paulo, SP 01305-000\nBrazil"
  )
  assert.equal(formatDeliveryAddress(fields({ city: "Toronto", state: "ON" })), "Toronto, ON")
})

test("round-trips US and international addresses, with and without apt", () => {
  for (const f of [US_APT, US, UK, BR, fields({ ...UK, apt: "Flat 2" })]) {
    assert.ok(sameDeliveryAddressFields(parseDeliveryAddress(formatDeliveryAddress(f)), f), formatDeliveryAddress(f))
  }
})

test("round-trips every combination of filled and empty fields", () => {
  const keys = Object.keys(EMPTY_DELIVERY_ADDRESS) as (keyof DeliveryAddressFields)[]
  const sample: DeliveryAddressFields = {
    fullName: "Jane Doe",
    street: "1 Market Street",
    apt: "Apt 4B",
    city: "San Francisco",
    state: "CA",
    postalCode: "94105",
    country: "United States",
  }
  for (let mask = 0; mask < 1 << keys.length; mask++) {
    const f = { ...EMPTY_DELIVERY_ADDRESS }
    keys.forEach((k, i) => {
      if (mask & (1 << i)) f[k] = sample[k]
    })
    const saved = formatDeliveryAddress(f)
    assert.ok(sameDeliveryAddressFields(parseDeliveryAddress(saved), f), `${JSON.stringify(f)} -> ${JSON.stringify(saved)}`)
  }
  // International partials.
  for (const f of [
    fields({ city: "London", postalCode: "SW1A 1AA" }),
    fields({ city: "Toronto", state: "ON", postalCode: "M5V 2T6", country: "Canada" }),
    fields({ fullName: "Oliver Smith", city: "London", country: "United Kingdom" }),
    fields({ street: "10 Downing Street", city: "London", postalCode: "SW1A 1AA" }),
  ]) {
    assert.ok(sameDeliveryAddressFields(parseDeliveryAddress(formatDeliveryAddress(f)), f), formatDeliveryAddress(f))
  }
})

test("keeps what is typed: spacing inside a field is tidied when saved, line breaks inside a field do not split it", () => {
  const f = fields({ fullName: "Jane  Doe", street: "1 Market\nStreet", city: "San Francisco" })
  assert.equal(formatDeliveryAddress(f), "Jane Doe\n1 Market Street\nSan Francisco")
})

test("reads addresses saved before the fields existed", () => {
  assert.deepEqual(
    parseDeliveryAddress("Jane Doe\n1 Market Street\nSan Francisco, CA"),
    fields({ fullName: "Jane Doe", street: "1 Market Street", city: "San Francisco", state: "CA" })
  )
  assert.deepEqual(
    parseDeliveryAddress("Jane Doe\n1 Market Street\nApt 4B\nSan Francisco, CA 94105"),
    fields({ ...US_APT, country: "" })
  )
  assert.deepEqual(
    parseDeliveryAddress("Jane Doe\n1 Market Street\nSan Francisco, CA 94105\nUnited States"),
    US
  )
  assert.deepEqual(parseDeliveryAddress("Jane Doe\n1 Market Street\nApt 4B\nSan Francisco, CA 94105\nUnited States"), US_APT)
  assert.deepEqual(
    parseDeliveryAddress("Jane Doe, 1 Market Street, Springfield"),
    fields({ fullName: "Jane Doe", street: "1 Market Street", city: "Springfield" })
  )
  assert.deepEqual(parseDeliveryAddress("just some text"), fields({ fullName: "just some text" }))
  assert.deepEqual(
    parseDeliveryAddress("Oliver Smith\r\n10 Downing Street\r\nLondon SW1A 1AA\r\nUnited Kingdom"),
    UK
  )
})

test("legacy addresses lose no text", () => {
  const words = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim()
      .split(" ")
      .sort()
      .join(" ")
  for (const s of [
    "Jane Doe\n1 Market Street\nSan Francisco, CA",
    "Jane Doe\n1 Market Street\nApt 4B\nSan Francisco, CA 94105\nUnited States",
    "Acme Corp\nAttn: Receiving\n500 Howard St\nFloor 3\nSan Francisco CA 94105\nUSA",
    "221B Baker Street\nLondon",
    "Musterstraße 12\n10115 Berlin\nGermany",
    "Jane Doe, 1 Market Street, San Francisco, CA 94105, USA",
    "just some text",
  ]) {
    assert.equal(words(formatDeliveryAddress(parseDeliveryAddress(s))), words(s), s)
  }
})

test("city, state and postal code lines", () => {
  assert.deepEqual(parseLocality("San Francisco, CA 94105"), { city: "San Francisco", state: "CA", postalCode: "94105" })
  assert.deepEqual(parseLocality("San Francisco, CA"), { city: "San Francisco", state: "CA", postalCode: "" })
  assert.deepEqual(parseLocality("London SW1A 1AA"), { city: "London", state: "", postalCode: "SW1A 1AA" })
  assert.deepEqual(parseLocality("Berlin 10115"), { city: "Berlin", state: "", postalCode: "10115" })
  assert.deepEqual(parseLocality("São Paulo, SP, 01305-000"), { city: "São Paulo", state: "SP", postalCode: "01305-000" })
})

test("empty and whitespace-only addresses give empty fields", () => {
  for (const s of [undefined, "", "   ", "\n\n", " \n \t \n"]) {
    assert.deepEqual(parseDeliveryAddress(s), { ...EMPTY_DELIVERY_ADDRESS }, JSON.stringify(s))
  }
  assert.equal(formatDeliveryAddress({}), "")
  assert.equal(formatDeliveryAddress(fields({ fullName: "  ", street: "\n" })), "")
})

test("the saved string still goes through the encrypted shopping profile unchanged", () => {
  const saved = formatDeliveryAddress(US_APT)
  const stored = encryptContactsWords([], 123n, 456n, { deliveryAddress: saved, email: "jane@example.com" })
  const back = openContactsWords(stored, 123n, 456n).profile
  assert.equal(back.deliveryAddress, saved)
  assert.deepEqual(parseDeliveryAddress(back.deliveryAddress), US_APT)
  assert.ok(MAX_PROFILE_WORDS > 0)

  // The size limit still applies to the one saved string, address and email together.
  let long = saved
  assert.throws(() => {
    for (let i = 0; i < 100; i++) {
      long += "\nExtra line of address text"
      encryptContactsWords([], 1n, 2n, { deliveryAddress: long, email: "jane@example.com" })
    }
  }, /too long/)
})

test("no em dashes in the delivery address fields or their helper", () => {
  for (const f of [
    "../src/lib/typhoon/address.ts",
    "../src/components/typhoon/delivery-address-fields.tsx",
    "../src/pages/guardrails.tsx",
  ]) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8")
    assert.ok(!src.includes("\u2014"), f)
  }
  assert.ok(!formatDeliveryAddress(US_APT).includes("\u2014"))
})
