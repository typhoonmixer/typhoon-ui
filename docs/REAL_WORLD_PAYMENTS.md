# Real-world payments (Laso)

An agent buys things in the real world with its vault's USDC through
[Laso](https://laso.finance/agent): one-time Visa cards for an online checkout, international cards,
gift cards, a reloadable card for subscriptions, Venmo/PayPal payouts, bank (ACH) payments and
payouts to a debit card. Laso is paid in USDC on Base with x402. The vault's USDC gets there over
the Privacy Bridge: a STRK20 bridge out over CCTP to one of the agent's **service wallets**,
addresses on Base derived from the owner's connect signature, one per service.

The owner chooses, per service, whether the agent may use it, the most one purchase may cost, and
how much it may buy without asking (Guardrails > Real-world). The default is to ask every time: the
agent sends the owner a link, and the owner approves that purchase with one tap. All of it is
enforced inside the proof of the bridge (guardrails v6, registry only: the vault class is
unchanged).

| Piece | Where |
|---|---|
| Services, their kinds and Laso routes | `app/src/lib/typhoon/core/services.ts`, `skill/typhoon-agentic-wallet/scripts/services.js` |
| Guardrails v6 (services), the derive's check, approvals | `contracts/src/guardrails.cairo`, `registry.cairo` (`bridge_service`, `use_approval`, `approve_purchase`), `crypto.cairo` |
| Service wallet derivation, setup file lines | `app/src/lib/typhoon/core/evm.ts`, `handoff.ts` |
| Real-world tab, approval page, Spending page | `app/src/pages/guardrails.tsx` (`RealWorld`), `approve.tsx` (`#/approve`), `spending.tsx` (`#/spending`) |
| Approvals (owner side) | `app/src/lib/typhoon/core/approvals.ts`, `owner.ts` (`ownerCalls.approvePurchase`), `store.tsx` (`approvePurchase`) |
| Approvals (agent side), the derive's checks before proving | `scripts/approvals.js`, `scripts/limits.js` (`bridgeService`, `checkPayment`), `scripts/agent.js` (`purchaseApproval`) |
| secp256k1, EIP-55, EIP-191, EIP-712, EIP-3009, SIWE | `scripts/evm.js` |
| Laso client (bound to one service), order engine, commands | `scripts/laso.js`, `scripts/orders.js`, `scripts/shop.js` |
| Tests | `contracts/src/tests/test_vectors.cairo` (`purchase_approval_vectors`), `skill/test/*.test.mjs`, `app/test/real-world.test.ts` |

## 1. Services

| Kind | Id | Laso route that sells it | Laso's range | Fee | Identity check |
|---|---|---|---|---|---|
| 1 | `usa-card` | `GET /get-card` | $5–1,000 | 0% | no |
| 2 | `intl-card` | `GET /order-intl-card` | $100–1,000, whole dollars | 3.8% | no |
| 3 | `gift-cards` | `GET /order-gift-card` | $5–9,000 (per product) | ~4.8% | no |
| 4 | `subscriptions` | `GET /fund-card-balance` (then `/create-reloadable-card`) | $5–10,000 | 0% | yes |
| 5 | `venmo-paypal` | `GET /send-payment` | $5–1,000 | 4.9%, $1.50 min | yes |
| 6 | `bank` | `GET /send-bank-payment` | $10–50,000 | 0.25%, $1.50 min | yes |
| 7 | `debit-payouts` | `GET /get-push-to-card` | 10–9,541.98 (USD, EUR, GBP) | 4.8%, $1.50 min | no |

Every Laso route is paid to the same address (`payTo = 0x3291e96b…4b2b37`), so the contract cannot
tell services apart by what Laso is paid. It tells them apart by **where the USDC goes**: each
service has its own wallet on Base, and the guardrails bind each service to its wallet.

## 2. Service wallets

Derived from the same SNIP-12 signature `(r, s)` as every other vault key (`core/keys.ts`), per
vault `v`:

```
seed_v = rehash0( poseidon('TYPHOON_LASO_SEED:V1', r, s [, v]) )        v omitted for vault 0
w_k    = rehash0( poseidon('TYPHOON_LASO_WALLET:V1', seed_v, k) )         k: the service's kind
0xW_k  = keccak256( secp256k1_pub_uncompressed(w_k)[1..] )[12..32]        EIP-55 cased
```

- A Poseidon output is below `2^252`, below the secp256k1 order, so any nonzero output is a valid
  key with no bias. `seed_v` is independent of the viewing, agent and owner keys.
- The setup file carries `TYPHOON_LASO_SEED=seed_v` (any network) and `TYPHOON_APP_URL` (where the
  owner approves). Turning a service on needs no new setup file: the agent derives every wallet.
- Each wallet is its own Laso account (SIWX sign-in with its key), so an identity check is per
  service.
- Pinned vectors (app and skill): seed `poseidon(LASO_SEED, 0x1234, 0x5678)` gives kind 1 →
  `0x610dB96c9bc1ac1EAD5DC54e353cdF198b869eBb`, kind 4 → `0x18a952d2Cc5b96118e85e1fDf4299eb4dA7013dF`.
- The skill refuses `transfer`/`withdraw` on Starknet to any of these numbers.

## 3. Guardrails v6

The plaintext is v5's followed by the services:

```
[ … v5 fields (S = 34 + 2n words with n recipients) …,
  n_services,                                   ≤ MAX_SERVICES = 8
  (kind, wallet, max_usdc_per_purchase, auto_max_usdc) × n_services ]
GUARDRAILS_MAX_LEN = 34 + 2·100 + 1 + 4·8 = 267
```

- `kind` 1–7, each at most once; `wallet` nonzero, `< 2^160`, each at most once.
- `max_usdc_per_purchase > 0`; `0 ≤ auto_max_usdc ≤ max_usdc_per_purchase` (USDC units, 6 decimals).
- Mode: `auto_max_usdc = 0` → *ask me every time*; `= max` → *fully on its own*; between → *on its
  own up to $X*.
- v5 guardrails still decode (no services).

The Real-world tab writes them. Turning a service on adds the Privacy Bridge's out adapter to
`protocols` and, if there is neither a USDC rule nor dollar limits for all tokens, a USDC rule (the
bridged USDC must be counted). It needs neither *withdrawals* nor the recipient list: a service
wallet is checked by its own rules. Modes other than *ask* need the owner's receipt email, and for
the card services (1, 2) a delivery address.

### The shopping profile

The delivery address and receipt email travel with the contacts (`set_guardrails`' `contacts`,
signed with the guardrails, encrypted under the same ECDH secret), after the names, as
`(0, word)` pairs: the words are `JSON.stringify({a: address, e: email})`, cut at character
boundaries into ≤ 31-byte felts, at most `MAX_PROFILE_WORDS = 16`. No recipient is 0, so a reader
that knows only names skips them. `CONTACTS_MAX_LEN = 1 + 2·100 + 2·16 = 233`. The agent reads them
(`profile`, `card show`) and cannot change them.

## 4. The derive's check (inside the proof)

For a bridge out (`Interaction::BridgeOut`):

```
bridge.adapter ∈ policy.protocols;  bridge.amount ≠ 0;  bridge.max_fee < bridge.amount
bridge_service(policy, mint_recipient, destination_domain):
    mint_recipient < 2^160                                   else TY_EVM_RECIPIENT_TOO_WIDE
    service = the policy's service whose wallet = mint_recipient
    service ⇒ destination_domain = 6 (Base)                  else TY_SERVICE_WRONG_CHAIN
    none    ⇒ allow_withdraw ∧ assert_bridge_recipient (a withdrawal, as before)
service ⇒ the wallet is not added to the paid recipients (their own limits don't apply to it)
…recipient limits…
service ⇒ value = Σ usdc_value(outflow) over the merged outflows (fees are not outflows)
          value ≤ max_usdc_per_purchase                       else TY_SERVICE_MAX_PER_PURCHASE
          value > auto_max_usdc ⇒ approval = use_approval(k, owner, wallet, value)
apply_spend …  (the bridged USDC also counts against the token and USDC limits, as before)
```

The release (second transaction) runs `bridge_service` again in `check_agent_release`, so a service
the owner turned off in between, or the wrong chain, stops it.

## 5. Approvals

An approval lets one bridge of up to `max_usdc` to one service wallet, until `expires_at`, for one
purchase (`intent_hash`). The owner's browser stores it; anyone may submit the call (the paymaster
relays it), because only the owner key's signature makes it usable.

```
secret        = poseidon('TYPHOON_APPROVAL_SECRET:V1', k)
slot_n        = poseidon('TYPHOON_APPROVAL_SLOT:V1', k, wallet, n)
floor_key     = poseidon('TYPHOON_APPROVAL_FLOOR:V1', k, wallet)
message_n     = owner_action_hash(chain, registry, 'approve_purchase', n,
                                  [secret, wallet, max_usdc, expires_at, intent_hash])
intent_hash   = poseidon('TYPHOON_PURCHASE_INTENT:V1', kind, max_usdc, byte_len,
                         31-byte words of JSON.stringify([order, what, where ?? "", note ?? "", ...(link ? [link, ...(image ? [image] : [])] : [])]))
link          = the product's page at the shop (https only, at most 500 characters, no user or password);
                appended only when given, so intents without one hash as before
image         = the product's photo, from that page (https, at most 500 characters; only with a link)
with a delivery: the words are JSON.stringify([order, what, where, note, link ?? "", image ?? "",
                ship ?? "", digital ? 1 : 0]) (8 fields, so never the same text as the forms above)
ship          = the delivery address the agent gives the shop: the owner's saved one (card buy)
digital       = nothing is shipped (card buy --digital)

The link is checked before the intent is made (`scripts/product-page.js`, required for `card buy`):
the skill opens it (redirects followed by hand, at most 5, each one https and at the same shop, with
or without www or a subdomain), and refuses it with `PRODUCT_LINK_BROKEN` when it does not open,
answers 4xx/5xx (401/403/429 included: a page the check cannot open is not shown to the owner),
is not HTML, has a "not found" title or main heading, has no title or heading at all, is the shop's
home page or redirects there (the product was removed), or moves to another site. The intent
signs the address the page really lives at after the redirects. The photo is read from the same
page: its `og:image:secure_url`, `og:image` or `twitter:image`, or (pages without one, such as
Amazon's) the main image's large version (`#landingImage` `data-old-hires`); http is upgraded to
https, and it is used only if it then answers 200 with an image type. A page with no photo still
passes, without one. The app shows it with `referrerPolicy="no-referrer"` and hides it if it fails
to load; loading it tells the shop's image server the owner's IP address, as opening the link does.

The delivery address: `card buy` puts the owner's saved delivery address (from the shopping profile,
lines kept, spaces tidied) in the intent, or `digital` with `--digital`; without a saved address and
without `--digital` it stops with `DELIVERY_ADDRESS_MISSING`. The approval page shows it under
"Deliver to" and compares it with the address saved in the guardrails it has decrypted: a check
when they match, a warning when they differ or none is saved. Signed in the intent, the address
cannot be changed after the approval; what the agent types at the shop's checkout is still not seen
by Typhoon (the residual risks below). The address travels in the link's fragment: it never reaches
a server through the app (fragments are not sent), but it is in the message the agent sends. This proves the page exists at
that shop when the purchase is made; it does not prove the agent buys the item on it (the residual
risks below).

registry.approve_purchase(slot, {max_usdc, expires_at, intent_hash, r, s})
    one write per slot (TY_APPROVAL_EXISTS); all fields nonzero (TY_APPROVAL_MALFORMED)

use_approval(k, owner, wallet, value)        (in the derive)
    for n in floor … floor + MAX_APPROVAL_SCAN (8), stopping at the first empty slot:
        live = ¬used(slot_n) ∧ expires_at ≥ block timestamp ∧ ECDSA(message_n, owner, r, s)
        take the first live one with value ≤ max_usdc        else TY_APPROVAL_REQUIRED
    the new floor skips the taken one and every non-live one before a live one
settle: used(slot) ← true (TY_APPROVAL_USED if already), floor ← max(floor, new floor)
```

- Slots name no vault: they need `k`, which only the owner and the agent have. The secret in the
  message binds the approval to this vault's viewing key, and the owner key to its owner.
- **Flow.** The agent quotes the purchase, computes the bridge, and if the service's mode needs it,
  saves the order as `awaiting-approval` and prints `approvalLink` =
  `TYPHOON_APP_URL/#/approve?r=base64url(JSON{v: vault, k: kind, m: max_usdc, o: order, w: what,
  p?: where, n?: note, u?: link, i?: image, s?: ship, d?: 1})`. The owner opens it: the app shows the purchase, recomputes
  `intent_hash`, finds the next free slot, signs `message_n` with the owner key derived from the
  connect signature (no wallet popup), and sends `approve_purchase` through the paymaster. It expires
  in one hour. The agent's rerun finds the approval whose `intent_hash` is this order's
  (`findApproval: mine`), then bridges at most its `max_usdc`.
- `max_usdc` = the bridge (purchase − what the wallet holds + Circle's fee cap) plus one more fee cap
  of headroom, up to the cent, never above the service's max. If Circle's fee moves past it, the
  agent cancels and asks again (`BRIDGE_ABOVE_APPROVAL`).
- **Owner-side review without a bridge.** When the wallet already holds enough (left from earlier
  bridges), nothing is bridged and the contract checks nothing; the skill still requires this
  order's approval in *ask* mode. That approval stays unused on-chain until it expires.
- **Freeze.** `subscriptions check` compares the reloadable card's charges (`/list-card-transactions`)
  with the merchants the agent funded. A charge by anyone else freezes the service back to *ask*
  (`frozen.json`), until an approved purchase of that service is paid.
- Vectors: `test_vectors.cairo::purchase_approval_vectors`, checked in the app and skill tests.

## 6. Routes each wallet may use

Off-chain, Laso has routes that move money elsewhere (`/withdraw`, `/agentWalletTransfer`,
`/fundAgentWallet`, `/agentX402Pay`, `/moveAgentWalletFunds`, `/withdraw-card-balance` with a
`destination_address`). The skill's Laso client is bound to one service and allows only its routes
(`checkRoute`): the common ones (`/auth`, `/get-account-balance`, `/get-auth-link`,
`/get-pricing`, `/get-supported-countries`, `/version`), the service's free routes, and as a
purchase only the service's paid route. `/withdraw-card-balance` is allowed for subscriptions only
back to the card's own Laso balance.

## 7. Laso protocol, as implemented

Verified against the live API on 2026-12-19 and the x402 reference client (`@x402/core`, `evm`,
`extensions` 2.34.0; `@signinwithethereum/siwe` 4.2.1).

**Sign-in (SIWX, CAIP-122 / EIP-4361).** `GET /auth` → `402` with
`extensions["sign-in-with-x"]`. The skill checks `domain` and the `uri` origin against the
configured Laso URL, builds the EIP-4361 text as siwe's `toMessage`, signs it with `personal_sign`
(`w_k`), and sends it in `SIGN-IN-WITH-X`. Tokens are kept per wallet in
`laso-session-<address>.json` (mode 600); refresh via `POST /auth {grant_type: "refresh_token"}`.

**Payment (x402 v2, `exact`).** The unpaid request answers `402` with `accepts[]`. The skill takes
only `network = eip155:8453`, `asset = Base USDC`, `payTo = Laso's address`, and `amount ≤
order.maxPrice`; it signs EIP-3009 `TransferWithAuthorization{from: 0xW_k, to: payTo, value,
validAfter: 0, validBefore: now + maxTimeoutSeconds, nonce}` and retries with
`PAYMENT-SIGNATURE`. Laso submits it, so a wallet never needs ETH.

## 8. Orders: never paying twice

```
new ─quote─▶ quoted ─(the owner's rules: on, max, approval)─▶ awaiting-approval ─approved─▶ quoted
quoted ─(wallet has enough)─────────────────────────────────────────────────▶ funded
quoted ─bridge out─▶ bridging ─(USDC on Base, ≤ 30 min)─▶ funded
   release failed after reserving: funding-reserved ─release─▶ bridging
   result unreadable: funding-unconfirmed (final; check, cancel, new order)
funded ─fresh quote, sign, save nonce─▶ paying ─Laso answers─▶ paid ─(USA card ready)─▶ done
paying, on resume: authorizationState(0xW_k, nonce) on Base USDC
   used → paid (or paid-unlinked, final);  not used → wait past validBefore → funded
```

Nothing is paid or bridged twice; one order per service runs at a time (`ORDER_IN_PROGRESS`).
A debit card payout's `redemption_url` is printed once and never saved.

## 9. Data handling

- Card numbers, CVVs, gift card codes and payout links reach the agent's context only through
  `card show`, `giftcard show` and the `push` answer. Every other output drops Laso's card fields,
  masks Luhn-valid numbers and removes JWTs. Order files and the ledger never store card data.
- `TYPHOON_LASO_SEED` is a secret like the viewing and agent keys; every output redacts it.

### Reading a card, and planning a bill (`scripts/cards.js`)

- `card show` needs no id: it lists the reloadable, US and international cards of the agent's own
  Laso accounts and reads the only one that can pay (`/get-card-data?card_id=`). Several:
  `CARD_CHOICE` with the list. A list that could not be read is `BALANCE_UNKNOWN`, never "no card".
- Laso answers a reloadable card with exactly one of `card_details` (cards made with
  `/create-reloadable-card`), `details_approval` (cards the owner made in another app: the issuer
  emails them; the approval id is kept in `card-notes.json`, so a retry does not email again) or
  `details_error`. Its `billing_address` is always null: shops check the address the owner gave at
  identity verification, which the owner tells the agent once (`reloadable billing`).
- `card pipe -- <program>` gives the same details to a program's stdin, without the agent's keys in
  its environment, and removes the number and CVV from what it prints.
- `reloadable plan` turns a bill (any currency, today's rate plus a margin) into one next command. It
  prefers the open card, never creates a second one (`CARD_EXISTS`), waits for a top-up under way,
  and gives no plan while a balance is unknown.
- A top-up is spendable at `credited`, not at `paid` or `delivered`: `reloadable fund` waits for it.
- A failed order prints where its money is (`money`), keeps why (`lastFailure`, scrubbed), and, when
  the bridge was reserved but not sent, how to resume that same order (`resume`, `resumeWhen`).

## 10. Residual risks

- **A compromised agent holds the wallet keys.** What it can spend is what reached the wallets: each
  bridge is bounded by the service's max and, above its auto limit, by an approval the owner signed
  for that amount (each approval funds at most one bridge). It cannot bridge to a service that is
  off, nor to another chain.
- **The derive takes the first live approval that covers the value, whatever its intent.** An
  approval left unused (a purchase paid from the wallet's balance) can fund another bridge of up to
  its amount within its hour. The owner approved that amount for that service either way.
- **Approval slots can be filled with junk** by someone who knows `k` (the agent): a denial of
  service only (approvals that don't verify are skipped and never used).
- **USDC on a wallet is outside the vault.** Orders bridge only what they need; the route allowlist
  keeps each wallet to its service.
- **Sepolia.** There is no Privacy Bridge adapter on Sepolia: services can be turned on and
  approvals stored and read, but no purchase can be made there.
- **Screened proofs.** Every bridge out uses two of the day's screened proofs, one to reserve and one to send (`status`:
  `screenedProofsLeftToday`).
- **Laso is custodial.** Balances, refunds and identity checks are Laso's, per wallet.

## 11. Mainnet test, with real USDC

1. Typhoon app (mainnet) > Guardrails > Real-world: turn on *US prepaid card*, max $10, *Ask me
   every time*; set the delivery address and receipt email; save. The vault needs USDC and ~20 STRK.
2. Agents > the agent > *Download setup file*; on the agent `connect`, then `wallets` (usa-card on,
   mode ask) and `limits` (`realWorldServices`).
3. `card buy --amount 5 --merchant <shop> --link <a product page at it> --why test`: `APPROVAL_NEEDED` with a link. Open it, tap
   Approve. `approvals --service usa-card` shows it.
4. Run the `retry`: it bridges (both hashes), pays Laso, prints the card. `approvals` shows it used.
5. Without approving, a second `card buy` must stop at `APPROVAL_NEEDED` and bridge nothing.
