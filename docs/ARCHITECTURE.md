# Typhoon architecture

Typhoon lets an AI agent move ERC-20s **privately** on Starknet for a human, through **STRK20**
(StarkWare's privacy pool), under **guardrails** the human sets to protect their money. The
guardrails are stored **encrypted on-chain**, linked to the human's wallet address, and enforced
**inside the proof** of each agent transaction — by the guardrails derive. Proof verification and
the transfer happen in **one atomic transaction**.

The agent holds the vault's viewing key, the derive's own decryption key, so it can read its
guardrails and know its limits before it pays (`typhoon-agent limits`, see
[The agent's limits](#the-agents-limits)). It can't change them or get around them: it declares
what it wants to pay; the derive decides. The agent can also swap or stake the vault's tokens
through DeFi protocols the owner allows, under the same guardrails, in the same proof and the same
settle ([Contract interactions](#contract-interactions-swaps-and-staking)).

## Components

| Component | Where | Role |
|---|---|---|
| `TyphoonRegistry` | `contracts/src/registry.cairo` | One per deployment. Encrypted guardrails keyed by vault (an owner may have several vaults, one per agent). **The guardrails derive** (`privacy_compute`) and the record settle (`privacy_invoke_with_computation`), which also calls the DeFi protocol of a swap or stake. Vault factory. Upgradable only after a public delay; its admin can stop every agent's payments ([Administration](#administration-upgrades-and-the-brake)). |
| `TyphoonVault` | `contracts/src/vault.cairo` | One per human. The STRK20 account holding the agent's private notes. In the proof, authorizes the agent's signature and binds the declared payment to the transaction's real actions. Never decrypts. |
| Policy engine | `contracts/src/guardrails.cairo` | Policy model, fixed-width encoding, pure rules (`apply_spend`), declaration comparison. |
| Crypto | `contracts/src/crypto.cairo` | STRK20-style ECDH + Poseidon encryption. |
| App core | `app/src/lib/typhoon/core/` | The owner's side in the web app: keys from the connect signature, guardrail **encryption**, recipient names, the owner's signed calls, and reading the vault. |
| Skill | `skill/typhoon-agentic-wallet/` | What the agent installs: `SKILL.md`; `scripts/typhoon-agent.mjs` and Typhoon's agent code next to it (plain JavaScript, edited in place: decryption of the guardrails and spend record, limits, payment declaration, signers, the `typhoon-agent` command); `scripts/typhoon-prover-linux-x64`, the prover (`scripts/build.sh` in `prover/`); `package.json`/`package-lock.json`, whose npm packages (starknet.js, and the STRK20 SDK from `vendor/`) the agent installs in the skill's `node_modules/` with SKILL.md's `npm ci --ignore-scripts --omit=dev`: exactly the locked versions, each checked against its integrity hash, no install script run. Needs Node.js ≥ 24. |
| Prover | `prover/` | `typhoon-prover`: StarkWare's SNIP-36 transaction prover as a one-shot command, on a low-memory Stwo stack. Proves each payment on the agent's machine, so the viewing key never leaves it ([below](#proving-on-the-agents-machine)). |
| App | `app/` | Agent tab: install the skill. Human tab: wallet, vault, guardrails, agent controls. |
| STRK20 pool | `starkware-libs/starknet-privacy` | Unmodified. Typhoon uses its public extension points. |
| Deploy | `contracts/scripts/deploy.ts` | Declares the vault class, deploys the registry. Refuses first what could not be undone: a class compiled by a Cairo the prover cannot run, a `STRK20_POOL` that is not a STRK20 pool (or not the class in `STRK20_POOL_CLASS_HASH`), an upgrade delay out of range, and on mainnet an admin that is the deployer or not a deployed account. Reads the registry back. |

## The derive / settle flow

The Veil pattern is a `*_derive` run inside a SNIP-36 virtual block plus a `*_settle` checking
`proof_facts`. Typhoon keeps that shape but must transfer **through STRK20**, which fixes where
the derive can live:

* a SNIP-36 transaction carries **one** proof;
* STRK20's settle (`apply_actions` → `validate_proof`) accepts a proof only if its single message
  is the pool's own: `message_to_l1_hashes == [hash(pool, class_hash, actions)]`.

So the derive runs **inside STRK20's virtual transaction**, through the two extension points
STRK20 executes in the proof: `privacy_compute` (a `ComputeAndInvoke` target) and the account's
`is_custom_signature_valid`.

```
AGENT (client side)                                        STARKNET (on-chain)
──────────────────────────────────────────────             ──────────────────────────────────
STRK20 SDK builds the vault's client actions:
  UseNote(s) · CreateEncNote(recipient, amount) · change
  · ComputeAndInvoke(registry, GuardedPayment)   ← "100 USDC to Bob"
TyphoonAgentSigner: declaration == actions? sign ['agent', r, s]
        │
        ▼  SNIP-36 virtual block (proven with Stwo)
 Privacy.__execute__  (caller 0, zero fee)
   ├─ compile actions
   │    └─ registry.privacy_compute(identity_key, payment)    ── THE GUARDRAILS DERIVE
   │         ├─ identity_key (from the pool) == h(vault, k, registry)
   │         ├─ decrypt the guardrails committed to the vault's owner key (ECDH with k)
   │         ├─ commitment check
   │         ├─ enforce: expiry · recipients · withdrawals · tokens · per-tx · per-window · rate
   │         │    · USDC limits for all tokens (Ekubo 30 min average price kept by refresh_price, checked fresh at the proving block)
   │         │    · a swap's min_out worth at least 95% of its input, at the same kept prices
   │         └─ next record = apply_spend(previous record, payment) → encrypted
   ├─ assert_valid_signature(vault)
   │    └─ vault.is_custom_signature_valid(calls, sig)
   │         ├─ agent signature (SNIP-12), not paused, agent set
   │         ├─ no forbidden actions
   │         └─ declared payment == what the actions actually do
   └─ send_message_to_l1(server actions)
        │
        ▼  proof + proof_facts attached to an Invoke V3 ─────────► Privacy.apply_actions   ── SETTLE
                                                                  ├─ sequencer verified the proof
                                                                  ├─ validate_proof: VIRTUAL_SNOS,
                                                                  │  freshness, message hash
                                                                  ├─ nullifiers, recipient note,
                                                                  │  change note  (the transfer)
                                                                  └─ registry.privacy_invoke_with_
                                                                     computation → write record
                                                                  all-or-nothing
```

If any guardrail fails, the derive panics, the virtual block fails and **no proof can exist**;
the prover's error names the rule. If the settle's record write fails (another proof settled
first), the **whole** transaction reverts, transfer included.

**The derive is never executed on-chain.** `privacy_compute` is the name STRK20 calls; the pool
calls it only from `compile_actions` inside `__execute__`, the virtual transaction the prover runs
off-chain. Its inputs (the viewing key, the declared payment) are the proof's private witness and
are never published: the settle transaction carries only the server actions, the proof and
`proof_facts`, and the on-chain hook `privacy_invoke_with_computation` receives only the derive's
output (slot id, salt, encrypted record). As in Veil, the derive also refuses to execute in a real
block (`assert_virtual_execution`: zero tip and zero gas prices, `TY_DERIVE_ONLY_IN_PROOF`), and
the SDK hands it only to the prover, never to the chain.

## Administration: upgrades and the brake

The registry's code *is* the guardrails derive, so whoever can replace it can change how every
vault's guardrails are enforced. It has one admin (on mainnet a multisig: `deploy.ts` refuses the
deployer), and replacing its class takes two steps a public delay apart:

```
propose_upgrade(C)   admin;  ready_at = now + upgrade_delay    → UpgradeProposed { C, ready_at }
upgrade(C)           admin;  C == the proposed class,  ready_at ≤ now ≤ ready_at + 14 days
                             → replace_class_syscall(C)      → Upgraded { C }
upgrade_delay        fixed at deployment, 1 to 30 days (deploy.ts: 3 days on mainnet)
```

Proposing again restarts the delay, `cancel_upgrade` drops the proposal, and a proposal not
installed within 14 days of `ready_at` expires. `get_pending_upgrade` returns `(C, ready_at)`, and
the app shows a scheduled update, with its date, on every page. An owner who does not trust it
pauses their agent before then: the vault's pause and agent key are checked by the vault itself,
which the registry's admin cannot change (each vault upgrades only by its owner). What a new
registry class could do is limited to the derive: it could loosen or tighten the guardrails. It
cannot sign for an agent, pass a paused vault or a removed agent, read guardrails without the
viewing key (a private input the prover supplies), or touch owner actions, which never call the
registry.

The admin also sets the prices the derive uses, for the limits for all tokens and for the value of
a swap (see **Price** below): `set_price_oracle(oracle, usdc, usdc_decimals, max_price_age)`
(Ekubo's Oracle extension, the USDC token and its decimals; `max_price_age` 1 s to 1 hour) and
`set_price_feed(token, {twap_period, underlying})` per token. A feed is one of:
* **Ekubo's average:** `{twap_period, 0}`, the time-weighted average over 30 minutes to 1 day
  (1800 s recommended).
* **A vault share:** `{0, underlying}`, for an ERC-4626 share such as a Vesu vToken or Endur's
  xSTRK. The share is worth what `convert_to_assets` gives, at the asset's own kept price. The
  asset must be the share's `asset()`: checked when the feed is set and on every refresh
  (`TY_BAD_PRICE_CONFIG`). Shares of shares are priced through the chain, at most 3 deep.
* **None:** `{0, 0}` removes the feed.

A wrong feed changes how much of a token *without its own rule* fits under an owner's USDC
limits, and the floor under a swap's `min_out`. Tokens with their own rule never use a price for
their limits. A token with no feed can't be spent under the USDC limits or swapped
(`TY_TOKEN_NOT_PRICED`).

**Settings behind the same delay.** The price settings, the feeds and the agent fee
(`set_agent_fee`) follow the upgrade's two steps whenever a change could loosen anything:
* **Propose:** the first call records the change and its `ready_at = now + upgrade_delay`
  (`PriceOracleProposed`, `PriceFeedProposed`, `AgentFeeProposed`).
* **Make:** the same call, with the same values, between `ready_at` and `ready_at + 14 days`,
  makes it (`PriceOracleSet`, `PriceFeedSet`, `AgentFeeSet`). Earlier it is refused
  (`TY_CHANGE_TOO_EARLY`); later it is proposed again.
* **Replace or withdraw:** other values replace a pending proposal and restart the delay;
  setting the values in force again withdraws it. `get_pending_price_oracle`,
  `get_pending_price_feed(token)` and `get_pending_agent_fee` return the proposal and its
  `ready_at` (0: none), and the events let anyone watch for one.
* **At once:** what only tightens takes effect immediately: a shorter `max_price_age` with the same
  oracle and USDC, removing a feed, a lower fee to the same treasury. So does every change before
  the registry's first vault (only vaults it created can use it), so a deployment configures its
  prices and fee in one go.

Every change to the price settings or a feed starts a new price epoch: no price kept before it is
used again until `refresh_price` keeps it anew.

Ekubo's oracle on Starknet: mainnet `0x005e470ff654d834983a46b8f29dfa99963d5044b993cb7b9c92243a69dab38f`,
Sepolia `0x003ccf3ee24638dd5f1a51ceb783e120695f53893f6fd947cc2dcabb3f86dc65`
(ekubo.org/docs/reference/contracts/starknet). Its oracle token is EKUBO on both; prices route
through token/EKUBO and EKUBO/USDC oracle pools. On mainnet use native USDC
(`0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb`, 6 decimals): read on
2026-12-07, its 30 minute averages matched market prices, while bridged USDC.e's EKUBO pool gave
prices about 1.75× too high (stale). **Manipulation and staleness.** An average over 30 minutes
cannot be moved by one flash swap: an attacker must hold the pool price away for the whole period,
block after block, against arbitrage. The cost of that is the depth of the token's EKUBO oracle
pools, so only tokens with deep, actively traded oracle pools should get a feed. A pool nobody
trades keeps its last price (Ekubo's average does not say how old the last trade is), so a feed
for a quiet pool can be stale.

The admin is handed over in two steps (`transfer_admin`, then `accept_admin` from the new admin).
`renounce_admin` freezes the registry for good: no upgrade and no brake.

**The brake.** `pause_agents` makes the derive and the settle refuse every agent payment of every
vault with `TY_AGENTS_PAUSED`, including a proof made before the brake, which can settle only once
it is released (`unpause_agents`). It is for an emergency, such as a flaw found in the derive while a
fix waits out the upgrade delay. It stops agents only: owners move their funds with their own
signature, which never reaches the registry. The agent checks the brake before proving
(`agentsPaused` in `typhoon-agent status`) and the app shows it on every page.

**The agent fee, the paymaster and the treasury.** No one needs a gas account: Typhoon's
paymaster (`paymaster/`) sends every transaction and pays its gas and the STRK20 pool's fee.
Every transaction it sends pays one fee, Typhoon's 9.5 STRK, privately, out of the vault's STRK
notes in the pool, inside the same proof: every agent move, and the owner's registration and
fundings.
* **How it's paid:** one STRK20 `Withdraw` from the vault's notes of `n · fee.amount`, `n` = 2
  for a bridge out (it prepays its release, which pays nothing), else 1. A guarded move (payment,
  withdrawal, swap, stake, loan, bridge out, shadow funding) pays it to the **registry**. A claim or
  shadow call, which doesn't call the registry, pays it to the treasury. The pool executes it
  itself.
* **Who enforces it:** for a guarded move, the guardrails derive. It puts the fee into its
  result (`GuardedSettle.fee`), and the registry's settle sends it to the treasury before anything
  else. Unpaid, that transfer fails and the transaction reverts, whatever code the vault runs
  (TY-28). The vault checks it first, for a clear `TY_FEE_NOT_PAID` (`bind_agent_payment`). For
  claims and shadow calls (`bind_inflow`) and for every owner transaction in the pool
  (`bind_owner_fee`, paid to the treasury), the vault is what enforces it. That holds because a
  vault only ever runs the registry's vault class: `upgrade` refuses any other class, even with
  the owner's signature (`TY_VAULT_CLASS_NOT_ALLOWED`). The admin changes that class with
  `set_vault_class_hash`, behind the settings delay. The paymaster also settles nothing whose
  simulation doesn't show the fee reaching the treasury.
* **At creation:** a new vault costs the paymaster its deploy and, later, the agent's registration
  in STRK20 (the pool's fee, 4.5 STRK on mainnet, plus gas), before the vault holds anything to pay
  from. So the owner's wallet pays Typhoon's fee for the vault first:
  `[STRK.approve(registry, fee), registry.pay_creation_fee(owner_public_key)]`, straight to the
  treasury, once per owner key and only before its vault exists (`TY_CREATION_FEE_PAID`,
  `TY_VAULT_EXISTS`). `create_vault` refuses an owner key whose fee is unpaid
  (`TY_CREATION_FEE_UNPAID`; no check while the fee is zero), so the paymaster's simulation
  refuses it before it spends anything. A private agent: the wallet pays, then the paymaster
  creates the vault. A linked agent: the wallet pays and creates it in one transaction. Anyone may
  pay for any key, so a stranger can only pay someone else's fee. The payment names the wallet
  and the owner key, and `VaultCreated` names the key and the vault: a private agent's wallet is
  linked to its vault on-chain, as it already is by a funding from that wallet.
* **Not spending:** the guardrails never count it, and neither the registry nor the treasury is a
  recipient.
* **Settings:** `get_agent_fee()` returns `{token, amount, treasury}`. The token is fixed at
  deployment. The admin may change the amount (`set_agent_fee`) and the treasury, but never above
  `MAX_AGENT_FEE` (20 STRK). A higher fee or another treasury waits for the upgrade delay
  (proposed, then made; see **Settings behind the same delay**). A lower fee to the same treasury
  takes effect at once.
* **What never pays:** owner actions and the owner's own STRK20 actions never reach the registry's
  settle, so they never pay it.
* **The treasury:** `TyphoonTreasury` (`contracts/src/treasury.cairo`) receives the fees. Only its
  owner can `withdraw(token, to, amount)` or `upgrade(class_hash)`, and ownership moves in two
  steps (`transfer_ownership`, then `accept_ownership` by the new owner).

## Proving on the agent's machine

The CLI proves each payment with `typhoon-prover`, which ships in the skill, instead of sending it
to a STRK20 proving service. The STRK20 SDK still builds the transaction and settles it; only its
`ProofProviderInterface` changes (`skill/typhoon-agentic-wallet/scripts/local-prover.js`). `TYPHOON_PROVER_URL` switches back
to a remote service.

It is StarkWare's own transaction prover (`starknet_transaction_prover` from sequencer
`PRIVACY-0.14.4-RC.2`, the revision STRK20 0.14.4-RC.2 is tested with), used as a library: the
`starknet_proveTransaction` params on stdin, the same JSON-RPC result or error on stdout. It reads
the reference block's state and storage proofs from `TYPHOON_RPC_URL`, runs the transaction in the
virtual OS, and proves that run with Stwo. The URL reaches it in its environment, never on its
command line (which every user of the machine can read, and node URLs often carry an API key).
Nothing in it is specific to Typhoon's contracts: the virtual OS runs the classes the transaction
calls, read from the node, so payments and swaps are proven by the same binary, and a new registry
or vault class needs no new prover, only to be declared ([`prover/README.md`](../prover/README.md)).

**It proves the whole transaction, not the derive alone.** Starknet accepts a SNIP-36 proof only
as a proof of the virtual OS running the transaction. The proof facts name that program
(`0x1c7be322…`, which Starknet 0.14.4 allows with proof version `PROOF2`), the block and its hash,
and the settle's `apply_actions` trusts the L2→L1 message that same run emits. The guardrails
derive is one call inside it (`__execute__` → `compile_actions` → `privacy_compute`). Its checks
bind the payment only because they are proven in the same run as the payment's notes and
nullifiers. A proof of the derive alone would carry another program hash, which Starknet refuses,
and would bind no transfer. So the statement and the proof bytes are StarkWare's; what changes is
where they are made and how much they cost:

| Change | Effect | What is proven |
|---|---|---|
| Low-memory Stwo: the provably.fast V2 port (`proving-v2.patch`) and proof2-evm's M20 pool sizes (`proof2-evm-m20.patch`), freed buffers returned to the kernel (`mallopt`) | peak memory ~16 GB (stock V2, snip36's measurement on macOS) → 2.1–2.3 GB (measured here, Linux) | unchanged: both STRK20 fixture proofs are byte-identical to stock V2 |
| The Starknet OS compiled without debug info (`sequencer-no-debug-info.patch`) | binary 110 → 71 MB | unchanged: every field but `debug_info` is identical, so the program hash is too |
| Fat LTO, one codegen unit, `panic = "abort"`, `x86-64-v3` | smaller binary; Stwo's SIMD code compiled for AVX2 | unchanged |
| Linked by zig against glibc 2.28, OpenSSL built in | runs on Debian 10+, Ubuntu 20.04+, RHEL 8+ | unchanged |

Measured on a 20-thread x86-64 machine (details and how to reproduce: `prover/README.md`):

| Run | Time | Peak memory |
|---|---|---|
| STRK20 transfer fixture (prove + verify) | 12.0 s | 2.18 GB |
| STRK20 withdraw fixture (prove + verify) | 11.7 s | 2.33 GB |
| A live Sepolia transaction, state read over a public RPC node | 23.5–24.8 s | 2.10 GB |

The live proof verifies with the sequencer's own verifier (`starknet_proof_verifier`), and the
same proof with one proof fact changed does not. It also proves under a hard 3 GiB memory limit.

**Contracts build with Cairo 2.22 (Sierra 1.10).** Since 2026-11-25 (Starknet 0.14.4,
sequencer `main-v0.14.4` 91dd392c, starknet-docs#1789), Sepolia's gateway declares only
Sierra 1.10.0 classes: Cairo 2.22's enum matches check the variant index before jumping on it,
and accepting only 1.10 keeps the exploitable pattern out of new classes. The prover compiles
each class it runs from Sierra, so it carries the same cairo-lang as the network (2.22.0-rc.0,
`prover/vendor/sequencer-cairo-2.22.patch`): it runs the Sierra 1.10 registry and vault, and the
older classes they call (accounts, the pool) compile to the CASM the network committed, as
before. The repository builds with Scarb 2.22.0; `deploy.ts` refuses a class from a newer Cairo.
Mainnet's gateway was not changed with Sepolia's (starknet-docs#1789) and is not checked here:
whether it takes a Sierra 1.10 declare needs checking before the mainnet deployment.

## Why the agent declares its payment

STRK20 fixes every action, including the record write, before the proof runs; `privacy_compute`
is the only code in the proof whose output becomes an on-chain write, and it does not see the
other actions. So the agent states what it pays (`GuardedPayment`: per-token outflows, every
address it reaches, whether it withdraws), the derive enforces the guardrails on that statement
and writes the record, and the vault — which sees every action — refuses the transaction unless
the statement is exactly true. An understated amount, a hidden recipient or a withdrawal declared
as a transfer cannot be proven.

## Supported protocols

Every Starknet project that integrates STRK20, as of 2026-12-06, and how Typhoon's agent uses it.
Each needs the owner to allow it in the guardrails (`protocols`, up to 12), except plain payments.
"Simulated" means the calls were run on mainnet state with `starknet_simulateTransactions` and
nothing was sent. None of these has run end to end through the pool yet: the registry is not
deployed on mainnet.

In the app and on the landing page, only AVNU, Ekubo, Endur and Vesu are open today. Shadow
Accounts (Troves, Opus, SuperVega, ArcX) and OFFMARKET (Polymarket, used privately) show as
"Coming soon": the owner cannot switch them on, and the positions page does not read them. The
Privacy Bridge has no row of its own in the app: it is how OFFMARKET moves money.

| Protocol | What the agent does | Route into STRK20 | Command | Verified |
|---|---|---|---|---|
| Any STRK20 address (DashX payroll, Haven, users of the Ready, Xverse and Bramble wallets) | Private transfers; withdrawals to public addresses if allowed | Payment (no adapter) | `transfer`, `withdraw` | Cairo tests against the real pool |
| AVNU | Swaps across Starknet exchanges | AVNU's adapter (`0x0426dc…be5e`) | `swap --via avnu` | Sepolia e2e; adapter simulated with live quotes |
| Ekubo | Swaps | Ekubo's swap anonymizer (`0x029c55…5c15`) | `swap --via ekubo` | Sepolia e2e; adapter simulated with live quotes |
| Endur | Stake STRK for xSTRK | Endur's deposit anonymizer (`0x030dee…0698`) | `stake --via endur` | Sepolia e2e; adapter simulated |
| Vesu | Lend and take back (Prime pool, nine markets) | Vesu's STRK20 helper (`0x028b49…c336`) | `lend`, `unlend` | Sepolia e2e (lend and take back); adapter simulated |
| Privacy Bridge | USDC to and from Ethereum, Base, Arbitrum, Optimism, Polygon | Outbound and inbound anonymizers | `bridge-out`, `bridge-release`, `bridge-in`, `claim` | Cairo tests; adapters read from StarkWare's source, not simulated |
| OFFMARKET (Polymarket) | Fund and withdraw an OFFMARKET account on Polygon | The Privacy Bridge | `offmarket fund`, `return`, `claim` | As the Privacy Bridge |
| Troves | Yield vaults: deposit, withdraw, redemption requests and claims | Shadow Accounts | `troves` | Sepolia e2e (Vault Kit: deposit, request, claim); others simulated |
| Opus | Troves: collateral, borrow, repay and close | Shadow Accounts | `opus` | Sepolia e2e on a fresh Opus (open, forge, withdraw, repay, close) |
| SuperVega | Buy options, exercise, claim | Shadow Accounts | `supervega` | Order book: price risk is the agent's (TY-20) |
| ArcX | Points markets: limit and market orders, cancel | Shadow Accounts | `arcx` | Order book: price risk is the agent's (TY-20) |
| Ekubo liquidity positions | Only through raw calls the agent writes | Shadow Accounts | `shadow-call --app ekubo --calls …` | Raw calls: the agent's risk |
| ForgeYields, Privily, Zylith, Polyhedge, Provable Games | Not supported | Announced; no STRK20 route published | none | |
| YieldStark, Chance | Not supported | Named on a community list only; not confirmed | none | |

The adapters' details are under *Contract interactions*; the bridge under *Bridging out* and
*Bridging in*; the four apps under *Shadow Accounts* and *Apps through shadow accounts*. The agent
lists what its owner allows with `typhoon-agent protocols`.

## Contract interactions: swaps and staking

The agent can also swap or stake the vault's tokens through a DeFi protocol's STRK20 adapter, and
the guardrails are enforced on it in the same proof and the same settle as on a payment. The
declaration says which kind of transaction it is: `GuardedPayment.interaction` is `None` for a
transfer or a withdrawal and `Some(ContractInteraction)` for a contract interaction. There is no
second invoke: the registry's one `ComputeAndInvoke` both derives (the guardrails) and settles
(the record, then the protocol call).

```
AGENT (client side)                                         STARKNET (on-chain)
─────────────────────────────────────────────               ──────────────────────────────────
STRK20 SDK builds the vault's client actions:
  UseNote(s) · change
  · CreateOpenNote(vault, token_out)              ← the vault's note for what comes back
  · Withdraw(adapter, token_in, amount_in)        ← the input, paid to the protocol's adapter
  · ComputeAndInvoke(registry, GuardedPayment { …, interaction: Some(
        { adapter, calldata, token_in, amount_in, token_out, min_out }) })
        │
        ▼  SNIP-36 virtual block
 registry.privacy_compute(identity_key, payment)            ── THE GUARDRAILS DERIVE
   ├─ everything a payment is checked against, and:
   ├─ adapter ∈ guardrails.protocols                       TY_PROTOCOL_NOT_ALLOWED
   ├─ amount_in ≠ 0, min_out ≠ 0                           TY_INTERACTION_MALFORMED
   ├─ token_out has a token rule, or USDC limits are set   TY_TOKEN_NOT_ALLOWED
   ├─ min_out × P(token_out) ≥ 95% × amount_in × P(token_in)  TY_MIN_OUT_TOO_LOW
   │    (P: the prices the registry kept, fresh at the proving block; both tokens priced)
   ├─ amount_in counted in the declared outflows           TY_PAYMENT_MISMATCH
   └─ next record = apply_spend(previous, outflows)        the input counts like a payment
   → GuardedSettle { record transition, interaction }
 vault.is_custom_signature_valid
   ├─ exactly one Withdraw to the adapter, of (token_in, amount_in)
   ├─ exactly one CreateOpenNote, to the vault itself, of token_out
   └─ nothing appended for the settle (invoke_additional_data empty)
        │
        ▼  proof ───────────────────────────────────────────► Privacy.apply_actions     ── SETTLE
                                                              ├─ the withdrawal: amount_in → adapter
                                                              └─ registry.privacy_invoke_with_
                                                                 computation(GuardedSettle)
                                                                 ├─ write the record (CAS)
                                                                 ├─ d = adapter.privacy_invoke(calldata)
                                                                 ├─ d == [{ note, token_out, amount }]
                                                                 │        TY_BAD_INTERACTION_OUTPUT
                                                                 ├─ amount ≥ min_out
                                                                 │        TY_OUTPUT_BELOW_MINIMUM
                                                                 ├─ token_out.transfer_from(adapter → registry)
                                                                 ├─ token_out.approve(pool, amount)
                                                                 └─ return d: the pool fills the vault's
                                                                    open note from the registry
                                                              all-or-nothing
```

The declaration, as the SDK sends it in `compute_additional_data` (Cairo `Serde`):

```
GuardedPayment = [vault, k, index, salt, n, (token, amount)×n, m, recipient×m, withdraws, interaction]
interaction    = 1                                                     None: a transfer or withdrawal
               | 0, 0, adapter, len, calldata×len, token_in, amount_in, token_out, min_out
                                                                       Some(Call): a swap, stake or loan
               | 0, 1, adapter, token, amount, mint_recipient (u256: low, high), max_fee (u256),
                 min_finality_threshold, destination_domain, note_id
                                                                       Some(BridgeOut): a reservation
```

The open note is STRK20's: created with an open amount and filled, in the same transaction, by the
deposit the invoke returns (the pool reverts with `UNDEPOSITED_OPEN_NOTES` otherwise; its packed
value is then `high = OPEN_NOTE_SALT = 1, low = amount`). Its depositor is the invoke target, the
registry, from which the pool pulls the output with `transfer_from`. The record is encrypted as
for a payment (`h('TYPHOON_STATE_ENC:V1', identity_key, n, salt, j)`).

**The protocols.** An adapter's `privacy_invoke` trades or stakes what it was paid, approves its
caller for the output and returns one `OpenNoteDeposit`; here the caller is the registry. Checked
on Starknet mainnet on 2026-12-06, from each adapter's ABI and a simulated `privacy_invoke` (with a
live quote) from an account that is not the pool: each returned one deposit of the output token
and approved its caller for it.

| Protocol | Adapter (mainnet) | `privacy_invoke` | Built from (`app/src/lib/typhoon/core/protocols.ts`) |
|---|---|---|---|
| AVNU swaps | `0x0426dc…be5e`, AVNU's PrivacySwapHelper | `(buy_token, calls: Span<Call>, note_id)` | AVNU's API: `swap/v3/quotes`, then `swap/v3/build` with `private: true`, whose executor must be this helper |
| Ekubo swaps | `0x029c55…5c15`, the swap anonymizer v5.1 | `(router, in_token, out_token, in_amount, swaps: Array<{ input_amount, route: Array<{ pool_key, skip_ahead }> }>, minimum_received: u256, note_id)` | Ekubo's quoter (`prod-api-quoter.ekubo.org`), through Ekubo's Router V3.0.13 |
| Endur staking | `0x030dee…0698`, Endur's deposit anonymizer | `(in_token, out_token, assets: u256, note_id)` | xSTRK's `preview_deposit` |
| Vesu lending | `0x028b49…c336`, Vesu's STRK20 helper | `(operation: Deposit 0 \| Withdraw 1, in_token, out_token, assets: u256, note_id)` | the vToken's `preview_deposit` (lend), `preview_redeem` (take back: the helper calls `withdraw(assets)`, which returns exactly `assets`) |
| Privacy Bridge out | `0x009067…9092`, StarkWare's outbound anonymizer | `(BuyParams { mint_recipient: u256, amount: u256, max_fee: u256, min_finality_threshold: u32, destination_domain: u32 })`, returns nothing | Circle's fee quote (`iris-api.circle.com/v2/burn/USDC/fees/25/{domain}?forward=true`); a reservation and a release, below |
| Privacy Bridge in | `0x03a7e7…86cb`, StarkWare's inbound anonymizer | `privacy_compute(identity_key, 'pmp-return', source_domain, nonce)`, then `privacy_invoke_with_computation(commitment, note_id, message: ByteArray, attestation: ByteArray)` | Circle's attested message (`/v2/messages/{domain}?transactionHash=`); an inflow, below |

The owner allows adapters in the guardrails (`protocols`, up to 12): these six, StarkWare's Shadow
Accounts anonymizer (below), and up to five more. Any other adapter of the swap shape can be called
with `typhoon-agent interact`. Vesu's markets are its Prime pool's nine vTokens (`VESU_MARKETS`,
each one's `asset()` read on mainnet; the agent checks it again before each loan).

**OFFMARKET** (Polymarket from Starknet) has no contract of its own in STRK20: it moves USDC to and
from Polygon through the Privacy Bridge, the same outbound and inbound adapters as above. The
agent's `typhoon-agent offmarket fund | return | claim` are `bridge-out`, `bridge-in` and `claim`
with the chain set to Polygon, under the same guardrails (the owner allows *Privacy Bridge out*
and *in*, withdrawals, USDC, and the Polygon address if they keep a recipient list).

**Bridging out: a reservation, then a release.** The pool allows one invoke-phase call per
transaction, and the outbound adapter pays nothing back, so a bridge out cannot be a guarded
interaction. It is two agent transactions:

1. *Reserve* (guarded, through the derive). The transaction withdraws `amount` of USDC to the
   registry and creates an open note of the vault's; it declares `Interaction::BridgeOut`. The
   derive checks the adapter is listed, withdrawals are allowed, `0 < max_fee < amount`, the EVM
   `mint_recipient` is listed (when the owner keeps a list), and counts `amount` against the
   token's limits; its settle step is `Reserve { note_id, token, amount, call }` with
   `call = h('TYPHOON_RESERVATION:V1', vault, k, adapter, token, amount, h(buy_params))`. The
   settle writes the record, stores `reservations[note_id] = call` and deposits the USDC back
   into that note. The vault binds the declaration as for an interaction, the input being the
   withdrawal to the registry.
2. *Release* (an `InvokeExternal` on the adapter, no derive). The vault's `bind_release` allows
   exactly one `UseNote`, one `Withdraw` of that note's token to the called adapter, and the call;
   it asks the registry `check_agent_release` (inside the proof: the adapter still listed,
   withdrawals still allowed, the recipient still listed, the agent active) and requires
   `get_reservation(note_id(spent note)) == h(…, adapter, token, amount, h(calldata))`. The
   reservation was counted, so the release writes no record. The pool refuses to spend a note
   twice, so a note pays one burn.

`note_id = h('NOTE_ID_TAG:V1', channel_key, token, index, 0)`, STRK20's. If another payment spends
the reserved note first, the bridge out is cancelled and the funds stay in the vault.

**Bridging in: an inflow.** Someone burns USDC on an EVM chain to the inbound adapter
(`mintRecipient` and `destinationCaller`) with `hookData` = the vault's commitment
`h(h(identity_key, 'pmp-return', source_domain), nonce)`, `identity_key =
h('IDENTITY_KEY_TAG:V1', vault, k, inbound)` (the agent prints the call: `bridge-in`; its nonce is
random below 1024, so two transfers do not share a commitment, and `claim` finds it again). Once
Circle attests it, the agent's claim is a `ComputeAndInvoke` on the inbound adapter: the pool
computes the commitment from the vault's own identity, the adapter checks the attested message
carries it, mints, and returns one deposit into the vault's open note. The vault classifies any
`ComputeAndInvoke` on a contract other than the registry as an inflow (`bind_inflow`): every
channel, subchannel and note it creates is the vault's, it may spend the vault's notes only into
the vault's notes, and it withdraws or deposits nothing; the registry's `check_agent_inflow`
requires the protocol listed and the agent active. Nothing leaves the vault, so nothing is
counted and no record is written.

**Shadow Accounts: apps without an adapter.** Troves, Opus, SuperVega and ArcX have no STRK20
adapter: their STRK20 integration is StarkWare's Shadow Accounts, which their own web apps use for
private mode. The anonymizer (`0x04f332…88a7` on mainnet) deploys, for each identity, app name and
number, a shadow account at a deterministic address, and makes calls from it on the identity's
behalf. For the vault it is listed in the guardrails like any protocol (*Shadow accounts* in the
app), and used in two kinds of transaction:

1. *Funding* (guarded, through the derive). The transaction withdraws `amount` of a token from the
   vault's notes to the shadow account; it declares `Interaction::FundShadow { anonymizer,
   dapp_name, nonce, account, token, amount }`. The derive checks the anonymizer is listed,
   recomputes the account,

   ```
   identity_key = h('IDENTITY_KEY_TAG:V1', vault, k, anonymizer)      STRK20's, for this vault
   commitment   = h(h(identity_key, dapp_name), nonce)                  the anonymizer's binding
   account      = contract_address(anonymizer, salt = commitment, SHADOW_PRIMER_CLASS_HASH, [])
   ```

   refuses any other address (`TY_SHADOW_ACCOUNT_MISMATCH`), and counts `amount` against the
   token's limits like a payment (`TY_MAX_PER_TX_EXCEEDED`, `TY_TOKEN_NOT_ALLOWED`, …). The settle
   writes the record; nothing comes back. The vault binds the declaration as for an interaction,
   the input being the withdrawal to the account.
2. *A shadow call* (an inflow, no derive). A `ComputeAndInvoke` on the anonymizer: the pool
   computes the vault's identity for it, the anonymizer makes the given calls from the vault's
   shadow account, then deposits what it is told to collect (`All`, `Diff` or `Exact(n)` of a
   token) into open notes of the vault's. The vault classifies it as any inflow (`bind_inflow`):
   every note it creates is the vault's, nothing is withdrawn or deposited by the vault, and the
   registry's `check_agent_inflow` requires the anonymizer listed and the agent active (below).

Only the vault's proofs produce its identity key, so only the vault can fund or direct its shadow
accounts, and the anonymizer only deposits back into the vault's own notes.

**What a shadow account may call (TY-20, accepted risk).** The guardrails bound what the agent
can move into a shadow account (the token limits per transaction and per window). What the
shadow account does with it is the agent's choice: Typhoon does not check its calls, so the agent
can use any app (Troves, Opus including `melt`, SuperVega and ArcX order books, raw calls). The
risk is the agent's and the owner's: an order at a bad price, or a call to a wrong recipient,
loses up to what was funded. The skill tells the agent so (SKILL.md, *Risks of shadow accounts*,
and a `risk` line in every app command's output), and the app tells the owner when they allow
Shadow Accounts.
* `set_shadow_anonymizer(anonymizer, enabled)`: the anonymizers vaults may fund
  (`TY_SHADOW_NOT_ENABLED` for any other). Enabling waits for the upgrade delay once a vault
  exists; disabling is at once, and what a shadow account holds can still come back.
* `check_agent_inflow` checks, for an inflow through it, that the owner lists the anonymizer and
  the agent is active.

The pool requires a non-zero deposit for each open note, so a collect of a token the
account holds none of reverts the whole call; the commands collect only what a call returns.

**Apps through shadow accounts.** Each app has its own shadow account (`dapp_name` = the app's
name, `nonce` 0 unless given). An app command (`typhoon-agent troves | opus | supervega | arcx`,
`skill/typhoon-agentic-wallet/scripts/apps.js`) reads the app's contracts on-chain, builds the calls and the collects, reads the
account's balances, funds any shortfall (each funding a guarded transaction; every funding is
checked against the guardrails before the first is sent), then makes the shadow call. If the call
fails after a funding, the funds stay in the vault's shadow account and the command says so; a
retry uses them. What stays in the account (vault shares, troves, options, unused change) is the
vault's, and the next command, or `shadow-call --collect`, brings tokens back.

| App | Contracts (mainnet) | Commands |
|---|---|---|
| Troves | Each vault listed by `app.troves.fi/api/strategies` (retired ones skipped, deprecated ones refused for deposits); the kind is read from its ABI: ERC-4626, meta-vault (`request_redeem` / `claim_redeem`, an NFT per request), Ekubo concentrated liquidity, YOLO | `vaults`, `position` (with redemption requests), `deposit` (for Ekubo CL the second amount at the vault's ratio +1%; the excess is refunded), `withdraw`, `claim` |
| Opus | Abbot `0x04d0bb…072f`, Shrine (CASH) `0x0498ed…5ada`, Sentinel `0x06428e…80cd` | `troves`, `open` (collateral and a required first loan of CASH), `deposit`, `withdraw`, `borrow`, `repay`, `close`; the forge-fee ceiling is the current fee +0.25%, refused above 3% unless given |
| SuperVega | 32 option order books (`SUPERVEGA_MANAGERS`), each `get_active_deployment` | `markets`, `buy` (a limit on the 3-significant-digit price grid), `exercise` (with a minimum payout where the contract takes one), `claim` |
| ArcX | The conditional-token order book `0x0089b3…6b02`, USDC | `markets`, `orders`, `buy` / `sell` (a resting limit order, or with `--now` matched against open opposite orders, best price first, at most 64), `cancel` |

Checked on mainnet on 2026-12-06 by simulating the calls built here from a mainnet account holding
the tokens (`starknet_simulateTransactions`, nothing sent): Troves meta-vault deposit and
redemption request, Ekubo CL deposit and withdraw, YOLO deposit and redeem; Opus open with a loan,
deposit, withdraw, borrow, repay, and open then close; SuperVega buy; ArcX limit buy and cancel,
market buy, limit sell and cancel, market sell. **Not simulated:** a Troves claim (no request was
claimable) and an ERC-4626 vault's withdraw, a SuperVega exercise that pays out (the call reaches
the contract's payout check; the options were out of the money) and a SuperVega claim. **Not run
end to end:** no funding or shadow call has gone through the pool and the anonymizer, because the
registry is not deployed on mainnet yet. SuperVega selling is not offered: the order book's
`place_sell_order` failed with *Insufficient ERC20 allowance* for every approval tried.

**Screening.** The pool screens open-note deposits by their depositor, according to its open-note
policy for that address (`get_open_note_screening_policy`: `Required` unless the pool's security
admin sets another). For a swap, stake, loan or a bridge out's reservation the depositor is the
registry, whichever protocol is called, so under `Required` each such settle needs a screening
attestation for the registry's address
(`SCREENING_REQUIRED` otherwise). StarkWare's proof interceptor takes the `ComputeAndInvoke`
target as the depositor of a transaction that creates an open note
(`proof-interceptor/src/screened-address.ts`), so a hosted prover attaches the attestation as for
any STRK20 swap. The local prover asks a proof interceptor itself (`TYPHOON_SCREENING_URL`,
`starknet_checkTransaction`, alongside the proof) and fails closed. On StarkWare's own pools the
attestation must come from StarkWare's screener, which only the Starknet Foundation's prover
attaches, reached through Starkscan's STRK20 prover relay. By default the agent sends every
transaction but a private transfer to an address already in the pool, and the app every one that
needs screening, unproven (`{ block_id, transaction }`, the
`starknet_proveTransaction` params), to Typhoon's paymaster (`POST /prove`, then poll
`GET /prove/:id`; `skill/.../scripts/paymaster-prover.js`, `app/src/lib/typhoon/paymaster.ts`).
The paymaster holds the Starkscan API key (`STARKSCAN_API_KEY`, never sent to a client): it
accepts only the pool's `compile_actions` invocation for a vault of its registry, runs the relay's
asynchronous job (`POST /v1/{chain}/prove`, then poll, `paymaster/starkscan.mjs`) and hands back
the proof with its attestation; the agent then settles it through `/settle` as any other.
The agent proves only transfers inside the pool locally (`cli.js` `proverFor`); those never go there. The key's budget is a
few proofs a day, each admitted job costing one, failed ones too, so the paymaster counts its
submissions per UTC day in a file and refuses past the limit before sending, limits them per vault
and per client, gives a repeated request its existing job, retries a submission only with its own
`Idempotency-Key`, and never resubmits on its own. A paymaster without a key answers
`PROVING_OFF`, and the agent stops before anything moves (`TY_SCREENING_UNAVAILABLE`; `STARKSCAN_BUDGET` when
fewer proofs are left than the command needs). Under `Delegated` (the Shadow Accounts anonymizer's
policy) the address screened is the one the depositor names, the shadow account the tokens come
from; the agent gets the attestation the same way as under `Required`, and checks
this before a shadow call that collects anything. A claim's depositor is the inbound adapter, which the
pool lists as `Exempt` (read on mainnet on 2026-12-06); the agent checks the policy before each
claim. A release deposits nothing.

**Price.** `min_out` is what protects the vault: the settle reverts if less comes back. The agent
sets it, as the quote less a slippage (by default 1% for swaps, 0.5% for staking). The adapter's
calldata is the agent's too: through AVNU's helper it supplies the calls, and Ekubo's anonymizer
swaps through whatever router the calldata names. So a compromised agent could otherwise swap the
whole input for almost nothing, to someone else. The derive therefore puts a floor under `min_out`
(`is_fair_exchange`): at the prices the registry kept, `min_out` must be worth at least the
input less 5% (`MAX_INTERACTION_LOSS_BPS` = 500):

    min_out × P(token_out) × 10 000  ≥  amount_in × P(token_in) × 9 500      (exact, in 512 bits)

`P` is a kept price (USDC base units per base unit, 128.128), one for USDC, read from storage at
the proving block and at most `max_price_age` old, as for the USDC limits. Both tokens must have a
feed (`TY_TOKEN_NOT_PRICED`), and the agent refreshes their kept prices before proving. A vault
share (a Vesu vToken, xSTRK) is valued through its vault's own accounting, so a deposit for shares
and a redemption pass at their real rate. A compromised agent can now lose at most 5% of what it
swaps, within the owner's limits for the input (each swap counts like a payment). The app tells
the owner so when they allow a protocol.

The floor uses averages, so it lags a fast market. When a token falls more than 5% within the
averaging period, a sale at the market price can be refused (`TY_MIN_OUT_TOO_LOW`) until the
average catches up; the agent retries later. The floor is as good as the feeds: only tokens with
deep, actively traded Ekubo oracle pools, and only vaults whose share price can't be pushed by a
donation, should get one.

**The pool's fee.** `apply_actions` takes the pool's fee in STRK from its caller (`collect_fee`, a
`transfer_from`; 4.5 STRK on mainnet and 2 on Sepolia when read on 2026-12-06). The paymaster
approves it in the same transaction, reading `get_fee_amount` when it sends, and pays it: the
9.5 STRK Typhoon fee on each transaction covers it. It simulates first and settles only Typhoon vaults'
transactions (`NOT_TYPHOON` otherwise; paymaster/README.md).

## Guardrails

| Field | Meaning |
|---|---|
| `token_rules[≤4]` | per token: `max_per_tx`, `max_per_window`. A token without a rule cannot leave via the agent. |
| `window_blocks` | window length. Windows are fixed epochs `[w·window_blocks, (w+1)·window_blocks)`, so around a boundary up to 2 × `max_per_window` can leave within a few blocks (the end of one window, the start of the next) |
| `max_txs_per_window` | agent transactions per window (0 = unlimited) |
| `recipients[≤100]` + `enforce_allowlist` | who the agent may pay (privately or by withdrawal); stored last, only as long as the list, so saves and proofs cost what it holds |
| `recipient_max_usdc_per_tx` (one per recipient, version 5) | a listed address's own limit: the most USDC value (6 decimals) one transaction paying it may send out, all tokens together, priced at the proving block like the limits for all tokens (0 = none). The tightest limit among the addresses paid applies, a bridge out's recipient included; an unpriceable token fails `TY_TOKEN_NOT_PRICED`, and over the limit fails `TY_RECIPIENT_MAX_PER_TX`. Per transaction only: it adds no state to the spend record, and the token and all-token window limits still cap the total |
| `allow_withdraw` | may the agent unshield to (allowed) public addresses |
| `expiry_block` | last block the agent may act (0 = never) |
| `protocols[≤12]` | the STRK20 adapters (DeFi protocols) the agent may swap or stake through; none = no swaps |

Agent transactions may never re-key the vault or make `InvokeExternal` calls, and create an open
note only for a declared interaction's output, to the vault itself.
Exactly one declaration, to the registry, is required. Self-transfers (change, consolidation,
shielding the vault's own public balance) are not outflows.

**Only the vault's owner key changes them.** `set_guardrails(vault, guardrails, signature)` stores
the ciphertext under that vault only with the signature of the owner key recorded in
`create_vault` (`TY_BAD_OWNER_SIGNATURE`; `TY_NOT_OWNER` for an address that is no vault), over the
vault, the whole ciphertext and the version it replaces, so a signature applies once and the
owner of one vault cannot touch another's. Who submits it does not matter. The derive reads the
guardrails stored under the vault being settled, committed to that owner key; the vault's owner
key, viewing key and registry are fixed at deployment. So no one else, and not the agent (it never
holds the owner key; its key signs only proven STRK20 calls, which can make no external call), can
change what the agent is held to. Anyone can *encrypt* guardrails to the vault's public key; only
the owner key can store them where the derive looks. The app reports a save only when the receipt
carries the registry's `GuardrailsUpdated` event for that vault.

**Recipient names.** The owner may name the wallets on the allowlist ("John"), so it can tell the
agent "send 20 USDC to john". The names are saved by the same call,
`set_guardrails(vault, guardrails, contacts, signature)`, and signed with the guardrails (the
params end with `[len, contacts...]`), so a save replaces both. They are encrypted under the
guardrails' ECDH secret and salt, so only the owner and the agent read them
(`get_contacts(vault)`):

```
p     = [a_0, m_0, a_1, m_1, …]                   address, name (UTF-8, ≤ 31 bytes, one felt)
c_j   = p_j + h('TYPHOON_CONTACTS_ENC:V1', S.x, salt, j)
tag   = h('TYPHOON_CONTACTS_CMT:V1', S.x, salt, 2n, p_0 … p_{2n−1})
stored  [tag, c_0 … c_{2n−1}]                    ≤ 201 felts (TY_CONTACTS_BAD_LEN); [] for none
```

The guardrails derive never reads them: they do not change what the agent may pay. The agent's
`--to john` resolves a name (case ignored; a unique prefix also works) only to an address in the
decrypted allowlist, else `TY_UNKNOWN_RECIPIENT` or `TY_AMBIGUOUS_RECIPIENT`. A tampered or
foreign name list fails its tag and is ignored.

## Keys and onboarding

(The vault-level reference, with the on-chain reads behind each value the app shows, is
[VAULT.md](VAULT.md).)

The vault is the STRK20 account: STRK20 binds a viewing key to an *address* (`public_key[user_addr]`,
written once by `SetViewingKey`) and authenticates that address through its own signature check,
which the vault implements (`is_custom_signature_valid`: owner key or agent key). The agent
needs no Starknet account of its own: it holds the vault viewing key and its agent key, and
Typhoon's paymaster sends its transactions.

None of these keys is random. As in the Veil SDK (`veil_contracts/sdk/src/viewingKey.ts`), the owner's
wallet signs one fixed SNIP-12 typed message and the keys are derived from the signature
(`app/src/lib/typhoon/core/keys.ts`):

```
typed data (SNIP-12 rev 1): StarknetDomain { name: 'Typhoon', version: 1, chainId: 'SN_SEPOLIA', revision: 1 }
                            (the domain of the vault's payment authorizations)
                            TyphoonVaultKeys { purpose: shortstring 'Typhoon vault keys v1',
                                               registry: ContractAddress, owner: ContractAddress }
                            (Veil's viewing-key message is rev 0. Rev 1 matches every other message
                             the owner signs, and the wallet shows text and addresses. test/keys.test.ts
                             pins the hash and the derived keys: any change there changes every vault's keys)
(r, s) = the OWNER's signature in what the wallet returns (never a cosigner's, see below)
viewing key   k   = rehash(h('TYPHOON_VIEWING_KEY:V1',   r, s))
agent key     a_i = rehash(h('TYPHOON_AGENT_KEY:V1',     r, s, i))
rehash(x)       = x if 0 < x < n/2, else rehash(h(x))      (uniform, as in Veil)
for the owner's vault number v ≥ 1, v goes after (r, s) in each hash (forVault in app/src/lib/typhoon/core/keys.ts):
  k_v = rehash(h(VIEW, r, s, v)) · a_v,i = rehash(h(AGENT, r, s, v, i))
  vault 0 keeps the keys above unchanged
```

* **Storage:** the agent stores `k` and `a_i` (agent.env) and uses them as before; the
  derivation only means the owner can never lose them. The agent is never given `(r, s)`, which
  would let it compute future agent keys.
* **Whose signature (`signatureToSeed`):** Veil's `signatureToRS` takes the trailing two felts of
  a longer array. For a Ready (ex-Argent) account with a guardian that is the *guardian's*
  signature, and the guardian is usually Ready's backend: it produced `(r_g, s_g)`, so it could
  derive `k` and every `a_i`, and the keys would change if the guardian were
  removed. Typhoon takes the owner's pair and refuses layouts where it cannot tell which that is:

  | Wallet returns | `(r, s)` taken |
  |---|---|
  | `[r, s]` or `{r, s}` (OZ, Braavos native, Argent without guardian) | `r, s` |
  | `[n, 0, owner_pk, r, s, …cosigners]` (Ready signer list, owner first) | `r, s`, which must verify under `owner_pk` over the vault-keys hash |
  | `[1, r, s, …]` (Braavos, Stark Signer first) | `r, s` |
  | `[r_o, s_o, r_g, s_g]` (legacy Argent with guardian) | `r_o, s_o` |
  | a non-STARK owner (passkey, secp256r1, Ethereum key), anything else | refused, `TY_BAD_KEY_SIGNATURE` |

  Whether a cosigning service also *sees* the owner's signature depends on the wallet's
  protocol; an account without a third-party cosigner avoids the question.
* **Recovery:** sign the same message again; the app checks `k·G` against the vault's stored
  viewing public key (vault `v` is `get_vault(O_v)`, its owner key's). With deterministic per-vault keys
  and a write-once STRK20 viewing key, this is what makes a lost `agent.env` recoverable — no
  contract change needed.
* **Rotation:** the vault is created with `a_0`; rotating moves to one past the highest index
  among every key the vault has accepted, so a revoked key is never re-enabled
  (`agentKeyIndices`): its `AgentSet` events, scanned from the vault's creation block (found by
  binary search over historical `getClassHashAt`, ~25 reads, so public RPCs never page from
  genesis), plus its current key read fresh, so a rotation the node has not indexed yet still
  counts. The agent holds `k` and `a_i` but not `(r, s)`, so it cannot compute the next key.
* **Determinism:** this needs a wallet that signs the same typed data identically every time
  (RFC-6979 ECDSA accounts do). Some account-abstraction signers do not; the app signs twice
  before creating a vault and refuses if the signatures differ.
* **Onboarding:** connect → sign, pay Typhoon's fee from the wallet & create vault → the agent registers the vault in STRK20 itself on its
  first run (agent-signed `SetViewingKey` and the vault's channel to itself, proven and sent through
  the paymaster, no further fee: the creation fee covers it; required before anyone can send it a
  private transfer, since STRK20 refuses unregistered recipients; the owner may still register it,
  paying Typhoon's fee) → set guardrails → fund (the owner's wallet deposits into its own private
  balance and transfers privately: Funding an agent from the owner's wallet, below) → hand off
  `agent.env`.

## Encryption (STRK20-style)

Constructions are those of STRK20's `EncChannelInfo` / `EncPrivateKey` / `EncUserAddr`
(`privacy::utils`, `privacy::hashes`): x-only ECDH on the STARK curve, an additive Poseidon
keystream, `<NAME>:V1` domain tags, a fresh salt per ciphertext.

**Guardrails** (40 felts, version 2), encrypted in the owner's browser to the vault's STRK20 viewing key `K`:

```
R = r·G                       r fresh per write; R.x stored
S = r·K = k·R                 the derive recovers it with the viewing key k
c_i  = p_i + h('TYPHOON_GUARDRAILS_ENC:V1', S.x, salt, i)
tag  = h('TYPHOON_GUARDRAILS_CMT:V1', S.x, salt, owner, 40, p_0..p_39)
on-chain, under the vault's address:  { R.x, salt, tag, c_0..c_39 }
```

The commitment is keyed by `S.x` because guardrails are low-entropy: an unkeyed hash could be
brute-forced from the public salt. The derive checks `derive_public_key(k)` equals the vault's
stored viewing key before decrypting.

**Spend records** are encrypted by the derive with
`h('TYPHOON_STATE_ENC:V1', identity_key, n, salt, j)`. The agent decrypts its latest one to know
what is left of the current window.

## The agent's limits

`TyphoonAgent.limits()` (`app/src/lib/typhoon/core/limits.ts`, CLI `typhoon-agent limits`) reads, at the proving
block, what the derive will read, with the same key, and applies the same rules:

```
S      = k·R
p_i    = c_i − h('TYPHOON_GUARDRAILS_ENC:V1', S.x, salt, i)
check    tag == h('TYPHOON_GUARDRAILS_CMT:V1', S.x, salt, owner, 40, p_0..p_39)
         decode with decode_guardrails' checks       (TY_GUARDRAILS_CORRUPT / _MALFORMED otherwise)

n      = next free slot                              (no record before the first payment)
s_j    = e_j − h('TYPHOON_STATE_ENC:V1', identity_key, n−1, salt, j)   of slot n−1
start  = block − block mod window_blocks             the current window's first block
carry    record.last_block ≥ start                   its last payment is in this window: carry its
                                                     count and totals; otherwise start from zero
left   = max_per_window − spent;  max now = min(max_per_tx, left)       (0 once spent ≥ the limit)
```

The record keeps the block of its last payment, not a window number: a window number computed
with the old `window_blocks` cannot be compared with one computed with the new, and when the owner
made windows longer it read as an earlier window, so the window's count and totals started again
from zero. Compared by block, a change of window length carries exactly the payments that lie in
the new window. Likewise, a token whose rule the owner removes keeps its running total in the
record until its window ends (while the record has room), so removing and re-adding a rule does
not refund it.

Payments are blocked outright when Typhoon's brake is on, the vault is paused or the agent
removed, after `expiry_block`, or when the window's payment count is used up. A per-window limit
the owner lowers below what was already spent this window stops that token until the window ends;
the other tokens can still pay. A test drives random payment sequences through a mirror of
`apply_spend`, with the owner changing limits, the window length and the token rules between
payments, and checks that `maxPaymentNow` is exactly the largest amount the derive accepts. The
limits only inform: the proof still decides, and another payment of the same agent may settle in
between.

**Checked before proving.** `TyphoonAgent.execute` (CLI `transfer`, `withdraw`, `swap`, `stake`,
`interact`) runs the derive's checks on the declaration first (`checkPayment`: expiry, recipients,
withdrawals, an interaction's protocol, minimum and output token, then `apply_spend`), so a payment the guardrails refuse fails at once, with the derive's code and the
limit in its message, instead of after a 10-60 s proving attempt. It runs at the proving block
(latest − 10), the block whose number the derive reads: StarkWare's virtual OS runs the
transaction with its base block's info. The check only saves a proving attempt; the proof decides.

**One payment after another.** A proof made within ten blocks of the agent's last settled
transaction would not see it: it would spend the note that one spent and take the spend-record
slot it wrote, and the settle would fail on-chain (the pool's write-once slot is taken). So the
agent first reads its next slot at the proving block; if that slot is already written at the
latest block, it waits until the proving block includes it (`TyphoonAgent.settledStatus`, a few
blocks at most).

## Spend records

* Slot `n` of a vault: `slot_id = h('TYPHOON_STATE_SLOT:V1', identity_key, n, 0)`, with STRK20's
  `identity_key = h('IDENTITY_KEY_TAG:V1', vault, k, registry)`. The **pool** computes the
  identity key from the account actually being proven and passes it to the derive, so no other
  account can run the vault's derive or write its records.
* Record: `(last_block, tx_count, (token, spent)×4)`: the block of the last payment, the
  payments and per-token totals of its window.
* The settle writes slot `n` once: a compare-and-swap. Slots and contents are pseudorandom, so
  records do not link a vault's transactions to each other or to the vault.

## Funding an agent from the owner's wallet

The agent's vault never receives a public transfer and never deposits for itself. The owner's
wallet deposits into its **own** private balance, then sends the amount privately to the vault.
A deposit always creates a note owned by the depositor (STRK20 and Veil alike), so this is the only
way a wallet's public tokens reach a vault without linking the two on-chain.

**Starknet (STRK20).** The wallet's STRK20 keys prove both steps, asked for with
`wallet_strk20InvokeTransaction` (`app/src/lib/typhoon/fund.ts` `depositToAgent`). What each settle
publishes:

```
deposit   Deposit(wallet, token, amount)            the wallet and the amount
transfer  the first to a vault: OpenChannel(vault)  the vault, without a sender or an amount
          later ones: notes and nullifiers only     nobody
```

Opening a channel publishes its recipient, so a deposit and the first transfer in one transaction
would say whose agent it is. The app never asks for the two together until the channel is open:

* **The first funding of an agent** is two requests. The first only deposits, into the wallet's own
  private balance. The browser remembers it (`typhoon.held.*`, `held-deposit.ts`) and the page offers
  to send it, whenever the owner likes, from 12 blocks later (a proof reads 10 blocks back). Nothing is
  deposited twice: the second request transfers what is held, and a request whose result could not be
  read is looked up before anything new is asked.
* **Later fundings** are one request with both actions, settled atomically.

`channelOpen` reads whether the channel is open from the pool, with the vault's viewing key, 30 blocks
back; one that can't be read counts as closed. A wallet that refuses both together (`PRIVACY_LEAK`) is
asked for the deposit alone. Time stays a hint: in a quiet pool, a channel to a vault opened seconds
after a deposit is easy to guess, which is why sending is a step the owner takes when they choose. The
wallet takes its fee from the private balance, once per request.

**BNB Chain testnet (Veil).** No EVM wallet proves Veil derives, so the browser does
(`app/src/lib/typhoon/bnb/fund.ts`). The owner's Veil viewing key comes from the connect signature,
like every other key: `k_o = keccak256(seed ‖ 'OWNER_VIEWING_KEY' ‖ 0) mod 2^248`. Three derives,
each authorized by the owner's wallet (Veil's SNIP-12 authorization hash, `personal_sign`), proven
in the browser and settled by Typhoon's paymaster (`POST /bnb/settle`, actions `owner_*`):

```
register  register_viewing_key_derive(user = wallet, k_o, ...)   once per wallet
          settle: pool.registerViewingKeySettle   publishes k_o·G for the wallet
deposit   deposit_derive(owner = wallet, k_o, token, amount, ...)
          settle: pool.depositSettle              pulls the token from the wallet (approved to the pool)
                                                  into a note in the wallet's own self-channel
transfer  private_transfer_derive(sender = wallet, recipient = vault, k_o, token, amount, ...)
          settle: pool.privateTransferSettle      spends the wallet's note into a note for the vault
```

The prover is Typhoon's EVM prover (`EVM-next/prover`, the compute program the pool pins) compiled
to threaded wasm (`EVM-next/prover/wasm`, served at `/app/prover/`). It runs in `prove.html`, the
only cross-origin isolated page (SharedArrayBuffer), opened as a small window and driven over a
same-origin BroadcastChannel, so the app stays unisolated for wallet pop-ups. The private inputs
(`k_o`, the hints) stay in the browser: the prover reads only public state (`eth_getProof`), and the
derive is never sent to a node as an `eth_call`. The token is any the pool lists (WBNB and the test
USDC, BTC and ETH). The owner's wallet pays gas only to approve it, to wrap BNB when it is WBNB, and to
take test tokens from their faucet.

What a proof costs the browser, measured on a private transfer (chain reads not included; every
proof is byte-identical to the native prover's, so the on-chain verifier is the same):

| Machine | Chrome | Firefox | WebKit |
|---|---|---|---|
| 16 threads | 13.8 s | 15.1 s | at most 8 threads |
| 4 cores, 8 threads | 26.5 s | 30.2 s | 26.2 s (cores not limited) |
| 2 cores, 4 threads | 48.9 s | | |
| 4 slow cores | 45.6 s | | |

It takes 170–220 CPU-seconds and 2.2 GB of memory. The chain is read in one request
(registration: 1–2 s on the public node) or two (deposit, transfer), state proofs included: the
prover runs the derive locally to learn what it reads, looking past checks that only fail for want
of a value. Outside the program's own contracts, the node is asked only about accounts the derive
itself reads.

The three settle in transactions of their own, and the first funding of an agent stops at the deposit,
as on Starknet: with the transfer seconds behind it, the channel it opens to the vault would show whose
agent it is. The money waits in the owner's private balance (`typhoon.held.*`) until the owner sends it;
a transfer that fails leaves it there too. Later fundings do both at once. What is already private is
used before the wallet is asked for a deposit, except what waits for the owner's other agents.

On both networks, public: the wallet's deposit (its address and the amount) and, the first time, that
someone opened a channel to the vault. Hidden: who that was, and what the vault received. The app never
sends funds to the vault publicly.

On BNB the agent's setup is three proofs: it registers the vault's viewing key, then shields 1 wei of
WBNB and 1 of USDC that the paymaster gives the vault (`shieldSettle`). The change of a payment returns to the vault's own
channel for the token, and only a deposit of its own opens that channel; private funding never does, and
without it a payment refuses with `NO_SELF_SUBCHANNEL`. The shields name the vault, as the registration
does, so they belong to the setup and never come right before a payment. BTC and ETH need none until
the agent sells part of a position; the skill's `open TOKEN` makes that shield. Balances in the app are shown
in whole gwei, which leaves that wei out.

## What is public

| Public | Hidden |
|---|---|
| each vault's owner public key, and that it updated guardrails or paused (and when) | for a private vault: which wallet owns it, and which vaults share an owner (each vault has its own owner key, its address is salted with it, and owner actions are signed, not sent, by it) |
| for a linked vault (compliance mode, chosen at creation): the owner's wallet (`get_owner_address`, `VaultCreated`) | for a linked vault too: its payments, balances, history and guardrails |
| the account that submitted a vault's creation or owner action: Typhoon's paymaster (`paymaster/`, when the app has `VITE_PAYMASTER_URL`), else the owner's wallet | the vault's balances and history |
| that guardrails exist, and their size (one felt per listed address, two per named one) | guardrail values, and the names of the wallets on the list |
| that a STRK20 transaction was Typhoon-guarded (registry invoke event), sent by Typhoon's paymaster; its fee, 9.5 STRK withdrawn from the pool to the treasury | which vault paid them, and the payment's sender and amount (STRK20) |
| STRK20's own public data: withdrawals, and who a newly opened channel is to (the first payment to someone names them, never who pays: the vault's own channel opens at registration, `docs/VAULT.md`) | records and their linkage |
| a swap or stake: the protocol, its calldata, the tokens, `amount_in`, `min_out` and what came back (the settle's server actions and the adapter's transfers) | which vault swapped (the output goes into an open note of an unnamed STRK20 account) |

## Trust and threat model

* **Agent compromised or hallucinating:** cannot produce a provable transaction outside the
  guardrails, misstate what it pays, run the derive as another account, or change guardrails,
  keys or pause state.
* **Who can decrypt:** anyone holding the vault viewing key — including whoever holds the owner's
  vault-keys signature, from which it is derived. The derive runs on the prover, with the vault
  viewing key as a private input, so whoever generates the proof holds that key. The agent proves
  its payments on its own machine and finds its notes by reading the pool's views from its own
  RPC node, so the key stays there. A remote STRK20 proving service holds it only if
  `TYPHOON_PROVER_URL` is set, a STRK20 discovery service only if `TYPHOON_DISCOVERY_URL` is set
  (`typhoon-agent status` lists them as `viewingKeySharedWith`), and a proving service of the
  owner's choice for the owner's own STRK20 actions (registration). The RPC node sees which pool
  entries are read (note and channel ids, never the key), which its operator could correlate; an
  own node avoids that. The agent reads its guardrails on purpose, to know its limits; they bind it
  because they are enforced in the proof, not because they are hidden from it.
* **Owner:** full control through their wallet (owner-signed STRK20 actions skip the guardrails).
* **Typhoon's admin:** can announce a registry upgrade, installed no sooner than the delay later
  and shown in the app, and can stop every agent's payments (the brake). It cannot stop an owner,
  sign for an agent, unpause a vault, read guardrails or move funds
  ([Administration](#administration-upgrades-and-the-brake)).
* **StarkWare:** the STRK20 pool is upgradable by StarkWare's governance, and Typhoon inherits
  that trust, as every STRK20 user does.
* **The skill's machine:** the packages are installed from the lockfile (integrity hashes) without
  install scripts; the prover runs only if its SHA-256 is the one pinned in the skill, with none
  of the agent's keys in its environment and the node's URL there rather than on its command
  line; everything the command prints is scrubbed of every form of every key, and of any API key
  in the service URLs, since an AI agent reads it into its context. The agent's runtime still holds the
  keys: a compromised machine can pay up to the guardrails, never past them.
* **Swaps and stakes:** the agent sets the minimum it accepts, so a compromised agent could trade
  at a bad price, up to the token limits; the owner chooses which protocols it may use, if any
  ([Price](#contract-interactions-swaps-and-staking)). A protocol that pays back less than the
  minimum, or another token, makes the whole transaction revert.
* **Screening:** a swap's output reaches the vault through the registry, which the STRK20 pool
  screens by default; whoever runs the screening check is sent the transaction, viewing key
  included, like a prover. A hosted prover does it itself; the local prover asks
  `TYPHOON_SCREENING_URL`, which `typhoon-agent status` lists in `viewingKeySharedWith` unless it
  runs on the agent's machine; by default the paymaster's `/prove` (`TYPHOON_PAYMASTER_URL`,
  listed there too) is sent every agent transaction but a transfer inside the pool, unproven, and has Starkscan's relay prove them, so
  the paymaster, Starkscan and the prover see the viewing key.
* **Paymaster:** sends every transaction and pays its gas and the pool's fee; it sees what the chain shows (and a
  request's network address, kept in memory for rate limits only), nothing beyond. It can refuse to
  send, not change what is sent: every call is signed and every proof binds its actions.
* **Policy-change latency:** a proof made against a block before a pause, key rotation or
  guardrail change can still settle until it expires (STRK20 `proof_validity_blocks`: 450 blocks
  on Sepolia, about 13 minutes at ~1.7 s per block). At most one: it takes the vault's next
  record slot, and every later proof must build on that record, so it reads the new state. The
  settle cannot re-check the owner's current settings without revealing which vault is paying.

## Verification status

* **Cairo (233 tests, snforge 0.63, 2026-12-13):** the **real** STRK20 `Privacy` contract (pinned git
  dependency) driven through `__execute__` (virtual-OS style: caller 0, no tip, zero resource
  prices — what STRK20's own `__validate__` requires) and `apply_actions` with installed proof
  facts. Covers the happy path; every guardrail refused by the derive; understated amounts,
  hidden recipients and disguised withdrawals refused by the vault; stale / raced records; another
  account running the vault's derive; the derive refusing to execute in a fee-paying transaction;
  impersonation and signature replay; pause / rotation / removal; missing and corrupted
  guardrails; owner override; only a vault's owner may set guardrails (another wallet, the vault
  itself and the pool are refused), another owner's forged guardrails
  never bind this agent, and an owner's change binds every later proof. Owner changes within a
  window: a new window length, a token rule removed and added back, a lowered limit, none of which
  refunds the window. Administration: only the proposed class is installed, only by the admin,
  only between `ready_at` and its expiry; re-proposing restarts the delay; a cancelled or expired
  proposal is never installed; the deployment refuses a delay out of range; the two-step admin
  handover and renouncing; the brake refusing in the derive and in the settle (a proof made before
  it settles only once it is released) while owners still move their funds; upgrades keep every
  guardrail and record. The vault's SNIP-6 `is_valid_signature` never authorizes it, not even
  with the agent's genuine signature over a transaction hash. Contract interactions, against the
  real pool with a mock adapter: a swap through an allowed protocol settles with the registry's
  screening attestation, and without it the pool refuses it; its input counts toward the window
  and the per-transaction limit; refused are an unlisted protocol, an output token without a rule,
  a zero minimum, an input other than declared or not counted, a missing input or output note, an
  output note for someone else or of another token, and anything appended for the settle; at
  settle, less than the minimum, an adapter that pays back nothing, another token, two deposits or
  no approval, and the brake, each revert the whole transaction. Shadow Accounts: a funding within
  the limits settles and one over them is refused; a funding to anyone but the vault's own shadow
  account (another address, another vault's, another nonce than declared, an unlisted anonymizer,
  one the admin did not enable) and one that pays other than it declares are refused; a shadow
  call settles only with every call listed and crediting the shadow account (a transfer out, a
  deposit for someone else, an approval to a non-app, an unlisted contract, a short calldata are
  refused, also after the anonymizer is disabled); the account's address and commitment equal
  what StarkWare's mainnet anonymizer returns (`get_shadow_accounts`, read on 2026-12-06).
  The value floor (second review, 2026-12-13): a swap that hands its input to anyone or leaves
  part of it with the adapter is refused, one losing up to 5% passes, and one without prices for
  both tokens or on a price older than the max age is refused; a deposit for vault shares is valued
  through the vault. Vault-share prices through their asset, shares of shares, a wrong or changed
  asset, at most 3 deep. The fee, price settings and feeds wait for the delay unless they only
  tighten, proposals expire, and everything is made at once before the first vault.
* **Cross-language vectors:** Cairo and TypeScript assert identical constants for ECDH, guardrail
  ciphertext and commitment, identity key, slot ids, `ClientAction` and `GuardedPayment`
  serialization (a payment's and a contract interaction's), and both SNIP-12 authorization hashes.
* **SDK (111 tests):** encryption, declaration and the vault's structural check, signers, refusal
  parsing; owner typed data hashes (starknet.js) equal the vault's hash. Signature-derived keys:
  pinned message hash and keys, the SNIP-12 rev 1 hash equal to what the wallet computes,
  determinism, domain separation, the owner's pair in every wallet layout (a guardian's signature
  never becomes the seed), recovery and rotation indices, the gas account's OZ address. Chain
  helpers against fake nodes: creation-block search (a node error is never read as "not
  deployed"), rotation from the creation block under event-indexing lag, the gas sweep's fee
  arithmetic, and the agent's reads pinned to the proving block; a transaction included but
  reverted is never reported as done (a registry refusal comes back as its `TY_` error). The
  agent's limits: guardrails and spend-record decryption against the Cairo vectors, every
  malformed guardrail refused, and the largest payment `limits` reports equal to what the
  derive's spend rules accept over random payment sequences. A payment is reported done only
  once its settle transaction succeeded: a reverted settle comes back as its `TY_` code, and a
  settle whose receipt can't be read as unconfirmed, with its hash (never as a retryable error).
  The skill set up in an empty folder as an agent installs it (its scripts and `package.json`,
  its installed packages) and run against a fake node, configured as the app configures it:
  `status`, `limits`, a refusal before proving, and a payment that gets as far as the installed
  STRK20 SDK reading the pool's views at the proving block, with every request going to the node
  and none carrying any form of any key; with `TYPHOON_DISCOVERY_URL` set, the discovery service
  is asked instead. A swapped or damaged prover refused and never made executable, another prover
  run only with its SHA-256; a chain or a vault not matching the configuration refused; the brake;
  a malformed key, and a node error quoting the viewing key, printed without it. Without its
  packages installed it answers `NOT_INSTALLED` with the `npm ci` command. The local prover
  provider: the proof handed to the STRK20 SDK as its remote provider hands it, a refusal keeping
  its `TY_` rule, a prover that dies explained (memory, CPU), started with none of the agent's
  keys in its environment; the screening check sent with the proof's own request, its attestation
  riding with the proof, and a refusal or an unreachable service failing the proof. Swaps: the
  derive's interaction checks before proving, the input withdrawn to the adapter and the vault's
  open note declared with the id the STRK20 SDK gave it, the pool's fee approved with the settle;
  each protocol's calldata laid out as the mainnet ABI reads it, from AVNU's, Ekubo's and Endur's
  quotes, with no address sent to the quote services; the skill's `protocols`, `interact`, a
  refusal before proving, and a swap that cannot be screened stopped before proving.
* **Mainnet adapters (2026-12-06):** AVNU's helper, Ekubo's anonymizer and Endur's anonymizer
  simulated on mainnet (`starknet_simulateTransactions`, nothing sent) from an account that is not
  the pool, with live quotes: each returned one deposit of the output token and approved its
  caller, as the registry's settle needs. Vesu's helper simulated the same way, lending STRK and
  taking part of it back: a withdrawal calls the vToken's `withdraw(assets)` and deposits exactly
  `assets`. The skill's builders run against mainnet and Circle (read-only): a Vesu loan and its
  return quoted (1 USDC → 0.973 vUSDC → exactly 1 USDC), Circle's fee caps for Starknet → Base
  (standard and fast), and a bridge-in call. The Privacy Bridge adapters' behaviour is read from
  StarkWare's source (`privacy-bridge`, `bridge-anonymizers`); the SDK's commitment matches
  StarkWare's frozen cross-language vector.
* **Bridge flows (Cairo, against the real pool):** a reservation and its release in two proven
  transactions, a replayed release refused by the pool, the reservation counted against the
  limits, a bridge out refused without withdrawals, without the recipient listed, without the
  protocol listed or with a fee not below the amount, a reservation that pays the registry other
  than it declares, a release that spends another note or another burn (`TY_NOT_RESERVED`), the
  owner stopping a reserved release (protocol, withdrawals or recipient removed); inflows: a claim
  into the vault, its own notes reshuffled, refused if it pays anyone else, without the protocol
  listed or with an inactive agent, and one call per transaction. The bridge vectors (declaration,
  `BuyParams` calldata, reservation, note id) agree between Cairo and the SDK.
* **Prover (`prover/`):** both STRK20 fixture proofs byte-identical to stock V2 (checked by
  `scripts/build.sh` before it installs). A live Sepolia transaction (StarkWare's dummy account
  sending 1 wei of STRK) proven by the shipped binary, through the SDK's `LocalProofProvider`
  too, with the accepted virtual OS hash in its proof facts; verified by `starknet_proof_verifier`,
  and refused once a proof fact is changed; proven again under a 3 GiB memory limit.

**Not yet verified:** a Typhoon swap, stake, loan, bridge out or claim end to end: the registry is not deployed on
mainnet, where the adapters are, and the adapters were simulated with an ordinary account as
their caller, not through the pool. StarkWare's demo runs its AVNU private swap only through
AVNU's paymaster; it gives no reason, and Typhoon submits it like a payment, through its own
paymaster. A Typhoon payment proven on Sepolia (virtual-OS block number semantics,
gas of the derive inside the virtual block): it needs the registry redeployed (Cairo 2.22,
above), a registered and funded vault, and the pool-view discovery run against the live pool.
Proving itself is verified on a live Sepolia transaction, not on a payment. The installed STRK20
SDK is only exercised up to its first read of the pool's views. The STRK20 paper PDF
could not be fetched (HTTP 403); constructions follow StarkWare's reference implementation,
commit `11664fbc`.
