import { hash } from "starknet"

/** An event in a transaction receipt, as the node returns it. */
export interface ReceiptEvent {
  from_address: string
  keys: readonly string[]
}

/** The registry's `GuardrailsUpdated` event: keys are [its selector, the vault]. */
const GUARDRAILS_UPDATED = BigInt(hash.getSelectorFromName("GuardrailsUpdated"))

/**
 * Whether a transaction stored new guardrails for `vault`. The registry keeps guardrails per
 * vault and saves them only with the signature of that vault's owner key, so this event is the
 * proof that a save changed what that vault's agent is held to (and no other vault's).
 */
export function savedGuardrailsFor(
  events: readonly ReceiptEvent[],
  registry: bigint,
  vault: bigint
): boolean {
  return events.some(
    (e) =>
      BigInt(e.from_address) === registry &&
      e.keys.length === 2 &&
      BigInt(e.keys[0]) === GUARDRAILS_UPDATED &&
      BigInt(e.keys[1]) === vault
  )
}
