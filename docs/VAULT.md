# The vault

Technical reference for a Typhoon vault: its contract, keys, STRK20 registration, the agent's gas
account, and how to read a vault's state yourself. The app's Vault page only says what the vault is
and how the agent uses it, and links here. For the protocol as a whole (the derive/settle flow,
encryption, spend records, threat model) see [ARCHITECTURE.md](ARCHITECTURE.md).

## The contract

`TyphoonVault` (`contracts/src/vault.cairo`) is the STRK20 account that holds the agent's private
notes. The registry is its factory, and one owner may have several: one vault per agent, each
with its own keys, money and guardrails, numbered 0, 1, 2… in the order they were created.

A vault is owned by a **key**, not a wallet: the owner key `o_v`, derived for vault `v` from the
owner's connect signature (see [Keys](#keys)). Its public key `O_v = o_v·G` is all the chain knows
of the owner:

```
TyphoonRegistry.create_vault(owner_public_key O_v, owner_address W, viewing_public_key K_v,
                             agent_public_key A_v,0, name N, signature [r, s]) -> vault
  W = 0: private vault, anyone may call it (the owner's wallet, or a paymaster), not recorded
  W = the owner's wallet: linked vault, only W may call it (TY_NOT_OWNER_WALLET)
  signature = o_v over owner_action_hash(chain, registry, 'create_vault', nonce 0,
                                         [W, K_v, A_v,0, 8, N_0..N_7])
  one vault per owner key (TY_VAULT_EXISTS) · salt = O_v
  constructor(O_v, W, registry, pool, K_v, A_v,0, N)
```

Owner actions carry the owner key's signature instead of coming from the owner's account:

```
owner_action_hash = poseidon('TYPHOON_OWNER_ACTION:V1', chain_id, target, action, nonce,
                             poseidon(params))
  registry  create_vault      nonce 0                         params [W, K, A, 8, N]
  registry  set_guardrails    nonce = version being replaced  params [vault, R.x, salt, tag, L, c_0..c_L-1, n, contacts_0..contacts_n-1]
  vault     set_agent · pause · unpause · execute · upgrade · set_name
                              nonce = vault get_owner_nonce   params [A] · [] · [] · calls · [class] · N
```

`upgrade` accepts only the registry's vault class (`get_vault_class_hash`): any other class is
refused, even with the owner key's signature (`TY_VAULT_CLASS_NOT_ALLOWED`). The admin changes
that class behind the settings delay (`set_vault_class_hash`). Every owner transaction in the pool
pays Typhoon's fee to the treasury, as the funding does (`TY_FEE_NOT_PAID` without it).

**Two modes, chosen at creation and fixed.** A *private* vault (`W = 0`) names no wallet: not
the registry, not the vault, not its address. A *linked* vault (compliance mode) records `W`
publicly as its owner (`get_owner_address`, and `VaultCreated`'s keys), so anyone, an auditor
included, can tie the agent to that wallet; its payments, balances and guardrails stay private
as in any vault. Only `W` can create a vault naming `W`, so no one can attribute an agent to
someone else's wallet, and the owner key signs `W`, so a submitter cannot change the mode. Both
modes are controlled the same way: the owner key signs, anyone submits.

**The agent's name** `N` is stored in the vault, encrypted with the owner key, from creation on
(`app/src/lib/typhoon/core/name.ts`); a rename is the owner-signed `set_name`. Only the owner reads it; the agent
never holds the owner key:

```
N   = [salt, c_0..c_6]                                   always 8 felts: the length stays hidden
p   = [byte length, w_0..w_5]                            UTF-8, 31 bytes per word, at most 186
c_j = p_j + poseidon('TYPHOON_AGENT_NAME:V1', o_v, salt, j)     fresh salt on every write
```

Each signature applies once (the nonce moves on), to one action, one target and one chain; a bad
one is `TY_BAD_OWNER_SIGNATURE`. Nothing on-chain names the owner's wallet: not the registry, not
the vault, not the vault's address. Whoever submits is the only link, so the app sends them
through Typhoon's paymaster, which keeps the wallet out entirely.

STRK20 binds a viewing key to the vault's address and authenticates that address through the
vault's `is_custom_signature_valid`, which accepts two signers:

| Signer | What it may do |
|---|---|
| owner key `o_v` | anything. Owner-signed STRK20 actions skip the guardrails. The envelope is signed for the vault, like the agent's |
| agent key | one guarded payment per transaction. The vault checks the agent's SNIP-12 signature, that an agent is set and not paused, that no owner-only action is present, and that the declared `GuardedPayment` is exactly what the actions do |

The vault never decrypts the guardrails. The **guardrails derive** does that: `guardrails_derive`
in `contracts/src/registry.cairo`, which STRK20 calls as `privacy_compute` inside the same proof
(see [What the next payment is checked against](#what-the-next-payment-is-checked-against)).

## Keys

All four secret keys come from one signature of the owner's wallet (`app/src/lib/typhoon/core/keys.ts`):

| Key | In `agent.env` | Public side, on-chain | Used for |
|---|---|---|---|
| owner key `o` | never (it stays in the owner's browser tab) | registry `get_vault_owner(vault)`, vault `get_owner_public_key` | signing every owner action and the owner's STRK20 actions (registration, deposits) |
| viewing key `k` | `TYPHOON_VIEWING_KEY` | `K = k·G`: vault `get_viewing_public_key`, and STRK20 `get_public_key(vault)` once registered | finding and spending the vault's notes. A private input of the guardrails derive, which decrypts the guardrails with it. The agent decrypts them with it too, to know its limits |
| agent key `a_i` | `TYPHOON_AGENT_KEY`, index in `TYPHOON_AGENT_KEY_INDEX` | vault `get_agent_public_key` (0 = no agent) | signing the agent's payment authorizations |

```
typed data (SNIP-12 rev 1): StarknetDomain { name: 'Typhoon', version: 1, chainId, revision: 1 }
                            TyphoonVaultKeys { purpose: 'Typhoon vault keys v1', registry, owner }
(r, s) = the owner's own STARK signature of it (never a guardian's or cosigner's)
vault 0 (the first):            vault v ≥ 1:
k   = rehash(h('TYPHOON_VIEWING_KEY:V1',   r, s))         rehash(h('TYPHOON_VIEWING_KEY:V1',   r, s, v))
a_i = rehash(h('TYPHOON_AGENT_KEY:V1',     r, s, i))      rehash(h('TYPHOON_AGENT_KEY:V1',     r, s, v, i))
rehash(x) = x if 0 < x < n/2, else rehash(h(x))
```

One signature covers every vault of the wallet; vault 0's keys are exactly those of a wallet's
only vault before vaults were numbered . Each vault's keys are
independent: one agent's `agent.env` says nothing about another vault's keys.

* **Storage.** Typhoon stores none of them. The app derives them in the browser tab and hands them
  to the agent in `agent.env`, and the agent keeps them in its secret store. The agent never gets
  `(r, s)`, so it cannot compute the next agent key.
* **Creation.** The wallet signs twice, and the app refuses to create the vault if the two
  signatures differ (`TY_NONDETERMINISTIC_SIGNATURE`): keys that can't be derived again would be
  lost. A wallet whose owner signature the app can't identify as a STARK signature (passkey,
  secp256r1 or Ethereum owners, unknown multi-signer layouts) is refused with
  `TY_BAD_KEY_SIGNATURE`. The accepted signature layouts are listed in
  [ARCHITECTURE.md](ARCHITECTURE.md#keys-and-onboarding).
* **Getting `agent.env` again.** Agent page → *Get setup file again*: sign once and check `k·G`
  against the vault's `K` (`TY_KEYS_NOT_DERIVABLE` otherwise). Then find the `i` whose `a_i·G` is
  the vault's current agent public key, and rebuild the file. The keys are the same as before.
* **Rotation.** Agent page → *Rotate key* moves `i` to one past the highest index the vault ever
  accepted, so a revoked key is never re-enabled. That history is the vault's `AgentSet` events from
  its creation block, plus its current key read fresh.
  The viewing key doesn't rotate, because STRK20 viewing keys are write-once.
* **What the agent can do with them.** Pay within the guardrails, and read them: its viewing key
  is the derive's decryption key, so `typhoon-agent limits` shows it what it may still send (see
  [What the agent can read](#what-the-agent-can-read)). It can't change the guardrails, the keys
  or the pause state. Only the owner key can: the registry stores guardrails under the vault,
  saves them only with that vault's owner-key signature, and the derive checks them against the
  owner key the vault was created with. The agent never holds the owner key.

## Registration in STRK20

The STRK20 pool refuses private transfers to an address with no registered viewing key, so the
vault must be registered before anyone can fund it. Registration is a STRK20 `SetViewingKey` for the
vault, made once (viewing keys are write-once). **The agent does it itself**, the first time it
runs; the owner does nothing for it:

- **Creating an agent** (`createVault` in `app/src/lib/typhoon/store.tsx`): the vault is created
  with its viewing key and first agent key (Typhoon's paymaster sends it for a private agent, the
  wallet for a linked one). That is all the owner does; the app then only shows whether private
  payments are on (the table below), with *Check again*.
- **The agent registers itself** (`node scripts/typhoon-agent.mjs register`, `register` in
  `skill/typhoon-agentic-wallet/scripts/agent.js`): right after `connect`, and whenever `status`
  shows `privatePayments: false`. It proves `.register()` (`SetViewingKey`, then the vault's channel to
  itself, nothing else) through the paymaster's `/prove`, signed `['agent', r, s]`, and Typhoon's paymaster
  sends it (`/settle`) and pays its gas and the pool's fee. It waits until the proving block (latest - 10) has the
  vault, and sends nothing when the pool already has the vault's key (`alreadyOn: true`).
- **Why the vault's own channel opens here.** The vault's change goes into its channel to itself, and
  opening a STRK20 channel publishes its recipient. Opened inside a payment, it would say which vault
  paid, next to who was paid. A vault registered without it opens it before its first payment, in a
  guarded transaction that pays nobody (`openOwnChannel` in the same file) and costs one more Typhoon fee.
- **What the vault accepts from the agent** (`AgentCall::Register`, `bind_registration` in
  `contracts/src/vault.cairo`): `SetViewingKey` alone (or with channels opened to the vault itself),
  never with a payment or anything that moves value. Like every agent transaction it needs the
  agent's key and an unpaused vault (`TY_PAUSED`). Only the vault's own viewing key can be
  registered: the proof's viewing key must derive the vault's `get_viewing_public_key`
  (`TY_VIEWING_KEY_MISMATCH`). It takes no Typhoon fee: the vault holds nothing private before it
  is registered, so there is nothing to pay it from. The paymaster settles it only as a vault's
  *first* registration (the pool has no key for it yet) moving nothing but the pool's fee
  (`firstRegistration` in `paymaster/server.mjs`).
- **The owner still can**: an owner-signed registration is accepted as before, with Typhoon's
  fee (`bind_owner_fee`). A first deposit from the owner's wallet into a vault that isn't
  registered yet registers and funds in one proof (`.register()`, then `deposit`, Typhoon's fee to
  the treasury).

Both read the result below first: when the pool holds a key other than `K`, the page shows
only the warning and offers neither way to send.

To check, call `get_public_key(vault)` on the STRK20 pool:

| Result | Meaning |
|---|---|
| `0` | not registered: the vault can't receive private transfers yet |
| `K`, the vault's `get_viewing_public_key` | registered |
| anything else | registered with a key other than `K`. Notes sent to the vault are encrypted to a key the agent doesn't hold, so it may not be able to spend them. The app warns the owner and hides both ways to fund the vault |

## Fees and the paymaster

No one in Typhoon needs a gas account. Typhoon's paymaster (`paymaster/`) sends every transaction
from its own account and pays its gas: the owner's signed calls (`/relay`), the registry's
`refresh_price`, and every proven STRK20 transaction (`/settle`): the agent's payments, swaps,
stakes and app moves, a bridge out's release, and the owner's registration and deposits. It also
pays the STRK20 pool's fee on each of those (the pool takes it from `apply_actions`' caller).

Every proven transaction the paymaster sends pays Typhoon's fee, privately, out of the vault's
STRK notes in the pool, inside the same proven transaction, by one STRK20 `Withdraw`:

```
Withdraw(to = treasury, STRK, n · fee.amount)    Typhoon's fee: 9.5 STRK per transaction
fee = registry.get_agent_fee() = (token, amount, treasury)
n   = 2 for a bridge out (it prepays its release, which pays nothing), else 1
```

* **Agent moves: enforced by the vault.** Its `bind_agent_payment` and `bind_inflow` (the
  derive's proof) refuse an agent transaction without exactly this withdrawal
  (`TY_FEE_NOT_PAID`). It is not the agent's spending: the guardrails don't count it (it goes
  through even when withdrawals are off), and the treasury isn't a recipient.
* **Owner transactions: enforced by the paymaster.** The registration and every funding carry
  the fee too (`proveAndSettle` in `app/src/lib/typhoon/fund.ts`), out of the STRK they deposit
  or the vault's notes. An owner who sends their own transaction, paying the pool's fee
  themselves, pays Typhoon nothing.
* **The pool's fee is the paymaster's.** It approves the pool for it in the same transaction and
  pays it (4.5 STRK on mainnet, read 2026-12-06). Each transaction's 9.5 STRK covers it (a bridge
  out's 19 covers its two). The paymaster settles only a transaction whose simulation shows the
  fee reaching the treasury, or a release paying out a note the registry reserved
  (paymaster/README.md). Anything else: `NOT_TYPHOON`.
* **STRK for the fees.** The owner's transactions add some when the vault runs low (`feeTopUp`:
  below this transaction's fee plus one move's, it adds enough for this one and four moves, in
  whole STRK). The agent refuses before proving when the vault's STRK doesn't cover a move
  (`TY_NO_FEE_STRK`).
* **Who's seen.** The withdrawal is public: STRK leaves the pool to the treasury. Like every
  STRK20 withdrawal, it doesn't say which vault paid.

## The owner's signature, in the app

* **One signature at connect.** Right after the wallet connects, the app asks for the vault-keys
  signature once (`unlockAgents` in `app/src/lib/typhoon/store.tsx`). The agents are found with
  it: vault `v` is `get_vault(O_v)`, for `v` = 0, 1, … until one has none. Every agent's keys
  come from it with `forVault(signature, index)`, so nothing asks again: its owner key (pause,
  guardrails, access keys and deposit approvals are signed in the tab, the wallet only submits), each agent's private balance (its unspent STRK20
  notes, found and decrypted with `k`: `privateBalances` in `app/src/lib/typhoon/fund.ts`) and
  its saved guardrails (decrypted with `k` and shown as the draft). The signature is kept in the tab's memory and never stored. If the owner declines
  it, no agent can be listed (nothing on-chain names the wallet): the pages offer *Open your
  agents* to sign later.
* **The signature is the ownership.** The owner keys come back only from the same signature. A
  wallet that cannot reproduce it (a multisig, a passkey, a lost seed phrase) loses control of
  its agents' vaults, including pulling their money back. The app makes the wallet sign twice
  before the first agent is created and refuses if the two differ.
* **Agent history (Agents → History).** Read from the chain with `k`, no indexer (the viewing
  key never leaves the tab; audit TY-02): `readAgentTxs` in `app/src/lib/typhoon/history.ts`.
  Spend record `n` sits in registry slot `stateSlotId(computeIdentityKey(vault, k, registry), n)`;
  its `last_block` is the proving block, and the transaction is the registry `StateAdvanced`
  event with that `slot_id` within 300 blocks after it. Its receipt classifies it: a pool
  `Withdrawal` to a known adapter is app use (*DeFi apps*; `OpenNoteCreated` tokens are what came
  back), a `Withdrawal` to another address is a withdrawal, none is a private
  payment. Amounts are the change in the record's running totals per token (from zero when a new
  window starts). Not shown: amounts in tokens without their own rule (counted only in USDC
  value), and money the agent received (unspent notes carry no sender or block on-chain).
## Reading a vault's state

The app reads everything it shows from these calls, and anyone can make them:

| What | Read |
|---|---|
| the owner's vaults | registry `get_vault(O_v)` for `v` = 0, 1, … (0 = none: stop); `O_v` from the connect signature |
| a vault's owner key | registry `get_vault_owner(vault)` (0 = not a vault of this registry) |
| owner key, nonce, registry, pool | vault `get_owner_public_key`, `get_owner_nonce`, `get_registry`, `get_pool` |
| mode, and the owner's wallet when linked | vault `get_owner_address` (0 = private) |
| agent name | vault `get_name` (8 felts, decrypted with the owner key: `decryptAgentName`) |
| viewing public key `K` | vault `get_viewing_public_key` |
| registered in STRK20 | pool `get_public_key(vault)` (see [above](#registration-in-strk20)) |
| agent public key | vault `get_agent_public_key` (0 = removed: no agent can pay) |
| paused | vault `is_paused` |
| guardrails | registry `get_guardrails_version(vault)` (0 = never set) and `get_guardrails(vault)` |
| fees | registry `get_agent_fee` → `(token, amount, treasury)`; the pool's own fee (`get_fee_amount`) is the paymaster's |
| Typhoon's brake on every agent | registry `are_agents_paused` |
| a scheduled registry update | registry `get_pending_upgrade` → `(class_hash, ready_at)` (class 0 = none; `ready_at` in seconds), and `get_upgrade_delay` |

From the agent's side, `typhoon-agent status` prints the same state, read at the proving block:
`vault`, `owner`, `paused`, `agentsPaused`, `agentActive`, `guardrailsSet`, `agentTransactions`
and `paymaster` (whether Typhoon's paymaster answers), with `chainId`, `viewingKeySharedWith`
(the services the configuration sends the viewing key to; none by default) and `typhoonFee`:
what each payment, swap and stake pays out of the vault's private STRK. STRK amounts print in base
units, as decimal strings. It first checks that the node serves `TYPHOON_CHAIN_ID` (`TY_WRONG_CHAIN`) and that the
vault belongs to the configured registry and pool (`TY_WRONG_REGISTRY`). `typhoon-agent limits`
adds what only the viewing key can read: the guardrails and what is left of them.

## What the next payment is checked against

A payment proof can only exist if all of these hold at its proving block:

0. Typhoon's brake is off (`TY_AGENTS_PAUSED`; the settle checks it again, so a proof made before
   the brake settles only once it is released).
1. The vault isn't paused (`TY_PAUSED`), and the agent's key is the one the vault accepts now. A
   removed agent fails with `TY_NO_AGENT`.
2. Guardrails are set (`TY_GUARDRAILS_UNSET` otherwise). With none, every proof fails.
3. The guardrails derive accepts the payment. The guardrails are stored per vault as
   `{R.x, salt, tag, c_0..c_{L−1}}`, with `L = 34 + 2·n_recipients` (34 to 234 felts: a fixed part,
   then only the listed addresses, up to 100, each with its own limit). These ciphertext felts are all that's public. The
   derive decrypts them with the vault's viewing key `k`, a private input of the proof:

   ```
   check  identity_key == h('IDENTITY_KEY_TAG:V1', vault, k, registry)   (passed in by the pool)
   check  derive_public_key(k) == K
   S    = k·R
   p_i  = c_i − h('TYPHOON_GUARDRAILS_ENC:V1', S.x, salt, i)
   check  tag == h('TYPHOON_GUARDRAILS_CMT:V1', S.x, salt, owner, L, p_0..p_{L−1})
   ```

   The recipient names saved with them (`get_contacts`, see ARCHITECTURE.md "Recipient names")
   are not read by the derive.

   It then enforces expiry, recipients, withdrawals, tokens, the per-payment and per-window limits
   and the rate on the declared payment; for a swap, stake or loan, also the protocol (one the
   owner allows), the output token (one with a rule, or a priced one when the owner set limits for
   all tokens) and a non-zero minimum; for a bridge out's
   reservation, the protocol, withdrawals allowed, the EVM recipient (when the owner keeps a list)
   and Circle's fee cap below the amount. Finally it returns the next encrypted spend record,
   which the settle writes.

   **Limits for all tokens, in USDC.** Besides its per-token rules, the policy can hold
   `usdc_max_per_tx` and `usdc_max_per_window` (words 40 and 41, in USDC's 6-decimal units; 0 and 0
   = not set). A token with its own rule is checked only against that rule: the rule replaces the
   limits for all tokens for that token, and its spend is not counted in the USDC total, so the
   most that can leave in a window is the USDC limit plus each token rule. A token without a rule
   may leave only if the USDC limits are set and the token is priced. USDC itself (the token the
   admin names in `set_price_oracle`) counts one for one. Any other token needs a price feed
   (`set_price_feed(token, {twap_period, underlying})`, admin; a change that loosens anything
   waits for the upgrade delay once vaults exist, see ARCHITECTURE.md) and a price the registry
   kept with `refresh_price` (anyone). For a feed `{twap_period, 0}`, `refresh_price` reads
   **Ekubo's Oracle extension**: `get_price_x128_over_last(token, usdc, twap_period)`, the
   time-weighted (geometric mean) price over the last `twap_period` seconds (30 minutes to a day;
   1800 recommended), never a pool's spot price. For a vault share's feed `{0, underlying}` (a
   Vesu vToken, Endur's xSTRK), it keeps the underlying's price first, then the share's:
   `convert_to_assets(10^18) × price(underlying) / 10^18`, checking that the share's `asset()` is
   still the underlying (`TY_BAD_PRICE_CONFIG`).
   Ekubo routes it through its oracle token, EKUBO (token/EKUBO and EKUBO/USDC oracle pools: fee 0,
   full range). A token without Ekubo oracle pools is `TY_TOKEN_NOT_PRICED`; pools with less
   history than the period are `TY_PRICE_STALE`. The derive reads only the kept price from storage
   at the proving block (an oracle call inside the proof ran out of prover memory) and requires it
   to have been kept within `max_price_age` seconds of the proving block's timestamp
   (`TY_PRICE_STALE` otherwise; `max_price_age` is at most an hour). The agent has the paymaster
   send `refresh_price` itself when a kept price it needs is missing or about to expire. The same
   kept prices value a swap: its `min_out` must be worth at least 95% of its input
   (`TY_MIN_OUT_TOO_LOW`), so both of a swap's tokens need a feed. The price is USDC base units per token base
   unit (128.128 fixed point), so decimals are already in it: the value is
   `ceil(amount × price_x128 / 2^128)` USDC base units, scaled to 6 decimals, one USDC counted as
   $1. It
   must fit `usdc_max_per_tx` (`TY_USDC_MAX_PER_TX`) and, with what was counted earlier in the
   window, `usdc_max_per_window` (`TY_USDC_MAX_PER_WINDOW`). The proving block's header, and so its
   timestamp, is bound to the proof (SNIP-36), so the staleness check can't be faked.

   Two agent transactions do not go through the derive, and write no record. A bridge out's
   release spends only the note its reservation counted, on that burn only, and the registry
   checks again that the owner still allows the protocol, withdrawals and the recipient. A claim
   of USDC bridged in only creates notes of the vault's, through a protocol the owner allows.

A pause, rotation or guardrail change applies to the next proof. A proof made before the change
can still settle until it expires (STRK20's `proof_validity_blocks`: 450 blocks on Sepolia, about
13 minutes). At most one can: it takes the vault's next spend-record slot, and every later proof
builds on that record.

## What the agent can read

The agent holds `k`, so it can run the derive's decryption itself. `typhoon-agent limits`
(`TyphoonAgent.limits()`, `app/src/lib/typhoon/core/limits.ts`) reads at the proving block:

```
S     = k·R
p_i   = c_i − h('TYPHOON_GUARDRAILS_ENC:V1', S.x, salt, i)
check   tag == h('TYPHOON_GUARDRAILS_CMT:V1', S.x, salt, owner, L, p_0..p_{L−1})

identity_key = h('IDENTITY_KEY_TAG:V1', vault, k, registry)
n            = the next free slot (agentTransactions); no record before the first payment
record       = registry get_state_slot(h('TYPHOON_STATE_SLOT:V1', identity_key, n−1, 0))
s_j          = e_j − h('TYPHOON_STATE_ENC:V1', identity_key, n−1, salt, j)
             = (last_block, tx_count, (token, spent)×4, usdc_spent)
```

It then applies the derive's rules at the proving block: if the record's last payment is in the
current window (`last_block ≥ block − block mod window_blocks`), the count and totals carry over;
otherwise they start from zero. It prints:

| Field | Meaning |
|---|---|
| `canPay`, `blockedBy`, `reason` | whether any payment can be made now, and if not, why: `TY_AGENTS_PAUSED`, `TY_PAUSED`, `TY_NO_AGENT`, `TY_AGENT_EXPIRED` or `TY_RATE_LIMIT_EXCEEDED`. A token whose total is above a limit the owner lowered shows `maxPaymentNow` 0 until the window ends; the other tokens can still pay |
| `expiryBlock` | last block the agent may act at (`null` = never) |
| `window` | `blocks`, `resetsAtBlock`, `blocksUntilReset`, `paymentsMade`, `paymentsLeft` (`null` = unlimited) |
| `tokens[]` | per token with its own rule: `maxPerPayment`, `maxPerWindow`, `spentThisWindow`, `leftThisWindow`, `maxPaymentNow` = min(per payment, left), in base units |
| `allOtherTokensInUsdc` | only when the owner set limits for all tokens: the same five fields in USDC units (6 decimals), for every token without its own rule |
| `recipients` | `"any"`, or the allowlist |
| `withdrawAllowed` | whether withdrawals to public addresses are allowed |

A wrong key, owner or tampered ciphertext fails the tag check (`TY_GUARDRAILS_CORRUPT`). The
numbers are a guide for the agent: the proof of each payment checks the guardrails again.

`typhoon-agent transfer` and `withdraw` run the same checks on the payment before proving
(`checkPayment` in `app/src/lib/typhoon/core/limits.ts`), so a payment the guardrails refuse fails at once with
the derive's code, for example `TY_MAX_PER_WINDOW_EXCEEDED: … (100 left this window; resets at
block 43200)`.
