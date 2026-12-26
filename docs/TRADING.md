# Trading guardrails

An owner can let an agent trade: buy tokens with USDC and sell them back to USDC, under 16 risk
rules enforced inside the proof of **every** agent transaction (guardrails version 7). The rules come
from the risk controls of three published trading-agent setups; the owner sets them under
Guardrails › Trading, follows the agent on the Trading page, and approves the buys the rules hold
back from a link the agent sends. Nothing here is chain-specific except where marked *(Starknet)*:
the same rules, layouts and arithmetic carry over to an EVM verifier.

Status: on Starknet mainnet since 2026-12-21, and on BNB Chain testnet since 2026-12-25 (§10).

| Piece | Where |
|---|---|
| The rules, the record, the arithmetic (pure) | `contracts/src/trading.cairo` |
| Their class, run by library call (`plan`, `apply`) | `contracts/src/trading_logic.cairo` (`TyphoonTradingLogic`) |
| Version 7 policy, decoding | `contracts/src/guardrails.cairo` |
| Markets, fills, trade approvals, deadline, depth pools, trading class | `contracts/src/registry.cairo` (`refresh_market`, `guardrails_derive`, `trading_markets`, `find_approval`, `set_depth_pool`, `set_trading_class`) |
| Owner side (encode, decode, cool-off, the Trading page's summary, approval links) | `app/src/lib/typhoon/core/trading.ts` |
| Trading tab, Trading page, buy approvals | `app/src/components/typhoon/trading-rules.tsx`, `app/src/lib/typhoon/trading.ts` (draft), `app/src/pages/trading.tsx`, `app/src/pages/approve.tsx` (`#/approve?t=`), `store.tsx` (`approveTrade`, `changeTrading`) |
| Agent side (same module without types; pre-checks, market refresh, approval links) | `skill/typhoon-agentic-wallet/scripts/trading.js` (generated from `trading.ts`), `agent.js` (`tradingAt`, `checkTradingRules`), `limits.js` (`checkPayment`, `tradingReport`), `chain.js` (`marketOf`) |
| Tests | `contracts/src/tests/test_trading.cairo` (62 unit), `test_trading_flow.cairo` (18 through the pool), `test_vectors.cairo` (`trading_vectors`), `app/test/trading.test.ts`, `skill/test/trading*.test.mjs` |

## 1. What a trade is

A trade is a contract interaction (a swap through an allowed adapter) between the registry's USDC and
one other token:

- **buy**: `amount_in` USDC for at least `min_out` of the token;
- **sell**: `amount_in` of the token for at least `min_out` USDC.

While trading rules are in force, every contract interaction must be one (`TY_NOT_A_TRADE`), so
staking and lending are refused. A trade's input is not counted against the spend limits
(`without_trade_input`); the trading rules govern it. It still counts as an agent transaction.
Payments, withdrawals, bridge transfers and shadow funding are "other" transactions: refused under
*no withdrawals* (`TY_TRADING_ONLY`) and while a stop is hit (`TY_STOP_HIT`).

## 2. Prices

`refresh_market(token)` (anyone; the paymaster relays it for agents) keeps, under the current price
epoch:

| Field | What | Used for |
|---|---|---|
| `mark` | the oracle's average over the last `MARK_PERIOD` (120 s) | stops, open results, sale floors, sizes |
| `value` | the token's kept price (`refresh_price`, ≥ 30 min average) | buys are valued at `min(mark, value)`: a short push of the pool cannot raise it |
| `hour_ago` | the same 120 s window, an hour earlier | the late filter (14) |
| hourly averages, last 24 h | `low`, `high`, number of hours; per hour in `hourly_prices` | the daily-range stop (16); peaks between transactions (`high_since`) |
| `depth_usd` | the depth of the token's depth pool (`set_depth_pool`, admin), when set | minimum liquidity (15), draining stop (16) |

The derive refuses a market that is missing, from an older epoch, or older than
`min(max_price_age, MAX_MARKET_AGE = 300 s)` at the proving block (`TY_PRICE_STALE`), and an hour
since the agent's last transaction that was never kept. A new price feed or depth pool bumps the
epoch: every market must be refreshed again.

Typhoon's fee (STRK) is booked as a loss at the **kept STRK price**: with a fee set, STRK must have a
kept price for a trading agent's transaction to prove (`TY_TOKEN_NOT_PRICED` otherwise). The agent
refreshes it with the markets.

## 3. The rules

USD amounts are USDC base units with 6 decimals; shares are basis points; durations seconds. 0 turns
a rule off unless said otherwise.

| # | Rule | Fields | Enforced |
|---|---|---|---|
| 1 | Token list | `tokens` (≤ 12), `block_list` | a buy's token must be on an allow list / off a block list (`TY_TOKEN_NOT_TRADABLE`) |
| 2 | No withdrawals | flag | no payment, withdrawal, bridge out or shadow funding (`TY_TRADING_ONLY`); also checked when a reserved bridge transfer is released (`check_agent_release`) |
| 3 | Approval / auto | `auto`, `auto_max_usd` | default: every buy needs the owner's approval; auto: buys worth ≤ `auto_max_usd` don't (`TY_APPROVAL_REQUIRED`) |
| 4 | Cool-off | `cool_off_secs` (≤ 30 days) | a looser save applies `cool_off_secs` after it was saved (from the rules in force); until then the field-wise tighter of the two holds. A tighter save applies at once |
| 5 | Position size | `size_usd`, `size_bps`, `risk_bps`, `wins_grow` | the position's cost after the buy ≤ `size_usd`; ≤ `size_bps` of the size base; `cost × (entry − stop) / entry ≤ risk_bps` of the size base. Size base = equity, capped at the bank unless `wins_grow` (`TY_POSITION_TOO_LARGE`) |
| 6 | Bank, max exposure | `bank_usd` (≠ 0), `exposure_bps` | the cost of open positions ≤ bank, and ≤ `exposure_bps` of the equity (`TY_MAX_EXPOSURE`) |
| 7 | Max open positions | `max_positions` (1–8) | (`TY_MAX_POSITIONS`) |
| 8 | No averaging down | `no_adds` | never a buy into a position worth less than its cost at the mark; with `no_adds`, never into a held position (`TY_AVERAGING_DOWN`) |
| 9 | Value floor | `slippage_bps` (1–1000) | buy: `min_out × min(mark, value) ≥ v × (1 − slip)`; sell: `min_out ≥ amount × mark × (1 − slip)` (`TY_MIN_OUT_TOO_LOW`) |
| 10 | Daily loss cap | `day_loss_usd`, `day_loss_bps`, `day_start_secs` | today's realized result, fees and open losses, minus the buy's worst case, may not pass the cap (the lower of the $ and the % of the day's starting equity); the owner's day starts `day_start_secs` after 00:00 UTC. Past it a buy needs an approval (`TY_DAILY_LOSS_CAP`) |
| 11 | Loss-streak pause | `streak_losses`, `streak_pause_secs` | after N losing sales in a row, no buy for the pause without an approval (`TY_LOSS_STREAK_PAUSE`) |
| 12 | Re-entry cooldown | `reentry_secs`, `reentry_same_day` | after a losing sale of a token, no buy of it for the cooldown (or until the next owner's day) without an approval (`TY_REENTRY_COOLDOWN`) |
| 13 | Drawdown stop | `drawdown_bps`, `restart` | no buy once the equity ≤ `hwm × (1 − dd)`, and no buy whose worst case would take it there (`TY_DRAWDOWN_STOP`). Only the owner lifts it, by raising `restart`, which is looser and so waits the cool-off |
| 14 | Late filter | `late_bps` | no buy when `mark > hour_ago × (1 + late)` (`TY_LATE_ENTRY`) |
| 15 | Minimum liquidity | `min_liquidity_usd` | no buy when the token's depth pool holds less (or there is none) (`TY_LOW_LIQUIDITY`) |
| 16 | Stops, exit-first lock | `stop_bps`, `stop_range_tenths`, `breakeven_bps`, `trail_start_bps`, `trail_bps`, `time_stop_secs`, `time_stop_gain_bps`, `flat_secs`, `flat_band_bps`, `max_hold_secs`, `drain_bps` | set at the buy (`stop_bps` below the entry and/or `stop_range_tenths` × the daily range; the higher stop); only tightened: to the entry at `breakeven`, then `trail` below the peak once `trail_start` up. Also hit: `time_stop` unless up `time_stop_gain`; `flat` within `flat_band`; `max_hold`; the depth pool lost `drain` since the buy. While any is hit, the only transaction allowed is a sale of a hit position (`TY_STOP_HIT`) |

Sales are never refused by a loss limit (10–13): only by their floor (9) and the stop lock (a sale of
a position whose stop is not hit, while another's is).

The soft limits (3, 10, 11, 12) let a buy through with the owner's approval of it. The hard ones
(1, 5–9, 13–16) don't.

## 4. The record

After the spend state (11 felts), while rules are in force, the derive writes the trading record
(header 16 felts, the rules in force, positions, cooldowns: ≤ 142 felts; layout in the header of
`trading.cairo`). Each transaction:

1. books the previous trade at its **real fill**: the settle records what the adapter paid back
   (`get_trade_fill(slot_id)`); the previous transaction booked it at its worst (`min_out`), and the
   difference is corrected now. A sale's final result decides the streak and the cooldown;
2. applies an owner's restart (positions written off at their marks, the book, the day, the streak,
   the pause and the cooldowns start over);
3. starts a new owner's day when one began;
4. brings every position's peak (from the mark and the hourly highs since the last transaction) and
   stop up to date, and checks the stops;
5. applies the transaction; Typhoon's fee is booked as a loss.

The drawdown stop is decided from booked results at the next transaction, never from a sale's
worst-case booking, so a sale that fills well never trips it.

## 5. Approvals

A buy a soft limit holds back needs an owner approval stored like a real-world purchase approval,
under the wallet `TRADE_APPROVAL_WALLET = 'TYPHOON_TRADE_APPROVAL:V1'`, with
`intent_hash = poseidon('TYPHOON_TRADE_INTENT:V1', token)`, covering the buy's value; it is used once.

- The agent sends `#/approve?t=<base64url {v: vault, t: token, m: max USD (6 decimals), why: code}>`
  (`tradeApprovalLink`). The app shows the buy, signs with the vault's owner key (from the connect
  signature, no wallet popup) and stores it through the paymaster (`approve_purchase`), valid 30
  minutes.
- The derive takes the first approval from the wallet's floor that is unused, unexpired, signed by
  the owner key, covers the value and names the token.

**Approval scan.** Used and expired approvals are passed over without counting; the derive checks at
most `MAX_APPROVAL_SCAN = 8` others and reads at most `MAX_APPROVAL_READS = 64` slots. Before this
change, eight approvals the agent never used blocked every later one for good (the floor moves only
when an approval is used); that also affected real-world purchases. The app and the skill mirror the
rule (`readApprovals`), and the app refuses to store an approval the derive could not reach.

## 6. Deadline, staleness

A trade's settle must land within `TRADE_DEADLINE = 300 s` of the proving block's timestamp
(`TY_TRADE_EXPIRED`); markets must be fresh at the proving block (§2). A trade proven at fresh prices
cannot be executed minutes later at stale ones.

## 7. The agent

Before proving (`agent.js`), the agent:

1. reads the rules in force (`effectiveRules` with `get_guardrails_saved_at`) and its record;
2. collects the markets the derive will read (every open position's token, the traded token) and the
   fee token's price; any stale one is refreshed through the paymaster (`refresh_market`,
   `refresh_price`), then it re-plans at a later proving block;
3. checks what needs no new arithmetic (`checkTrade`): token list, stop lock, drawdown stop, no adds,
   max positions, trading only; then the soft limits, and looks up a covering approval. Without one
   it stops with the limit's code and the approval link (`tellHuman`);
4. leaves sizes, exposure, floors, late and shallow markets to the proof. A soft-limit refusal from
   the proof also carries the link.

`limits` reports the rules in force and where the agent stands (`trading`).

## 8. Deployment *(Starknet)*

`contracts/scripts/deploy.ts` declares `TyphoonTradingLogic` and calls `set_trading_class` (at once,
before the first vault; once vaults exist, a change waits the upgrade delay:
`get_pending_trading_class`). Without it, a vault with trading rules is refused
(`TY_TRADING_UNAVAILABLE`); other vaults are unaffected. Depth pools are listed in
`price-config.ts` (`depthPools`) and sent by `set-prices.ts`; none are configured yet, so rules 15
and the draining stop refuse every buy until they are. The paymaster relays `refresh_market`.

Upgrading the deployed mainnet registry is a registry class upgrade (propose, wait the delay,
upgrade), then `set_trading_class` (waits the delay too, since vaults exist).

## 9. Residual risks

- **Released bridge transfers**: a bridge out reserved before trading rules were saved can still be
  released; the release checks *no withdrawals* but cannot read the trading record, so it does not
  see the stop lock.
- **Adapter calldata is the agent's**: the floors (9) bound what comes back, not the route.
- **Oracle pools**: marks are Ekubo averages; a pool moved for 2 minutes moves the mark (the value
  floor uses the slower `value` too for buys).
- **Approvals cover a token and an amount**, not a price: every hard rule still applies to the buy.

## 10. BNB Chain testnet

The same 16 rules, checks and error codes, in Solidity, inside the proof of every guarded action. The
contracts were compared with the Cairo ones step by step on a recorded trace of both
(`EVM-next/contracts/test/TradingTrace.t.sol`, `trading-trace.json`).

| Piece | Where (`EVM-next/`) |
|---|---|
| The rules, the record, the arithmetic | `contracts/src/TradingRules.sol`, `TradingBook.sol`, `Packing.sol` |
| The derive (all guardrails) | `contracts/src/TyphoonRegistry.sol` (`privacyCompute`, `privacyComputeWithdrawal`) |
| The on-chain half: records, fills, approvals, owner actions | `contracts/src/TyphoonSettle.sol`, called through the registry |
| Prices and the swap | `contracts/src/TyphoonMarkets.sol` |
| Test tokens and their markets | `contracts/src/testnet/TestMarket.sol` |
| Agent side | `typhoon-agentic-wallet-evm/scripts/trading.mjs` (generated from `trading.ts`), `guardrails.mjs` (the words) |
| Owner side | `app/src/lib/typhoon/bnb/chain.ts`, `store.tsx`, `guardrails.js` |

**A trade is one transaction.** It is Veil's `withdraw_with_compute_derive`: the paid token goes from
the vault's private notes to `TyphoonMarkets`, the registry swaps it on PancakeSwap V3 for at least the
`min_out` the proof commits to, and the pool puts what came out in an open private note of the vault.
The registry writes the record and what the swap really paid (`fill`), which the next derive books. A
withdrawal is the same derive with a recipient instead of the markets.

**Prices.** `TyphoonMarkets.refresh` reads each token's PancakeSwap V3 pool against the test USDC, from
the pool's own price history: `mark` over 2 minutes, `value` over 30, the price an hour ago, 24 full
hourly averages, and the pool's depth. Dollar limits take a price up to an hour old, trades one up to
5 minutes old, both checked at the proof's block. A changed market waits 2 days. PancakeSwap's own testnet pools are far
from real prices, so `TestMarket` runs pools for test BTC and ETH and for WBNB, and moves each one to
its Chainlink price whenever prices are refreshed.

**Approvals.** The owner signs `ApproveTrade(vault, token, maxUsd, expiresAt, number)` (EIP-712) with the
vault's owner key. It is left on-chain encrypted with the vault's identity key, in a slot only the
agent recognizes (`leaveApproval`), so nobody can tell whose approval it is, or for what. The derive
checks the signature; the settle marks it used.

**What differs from Starknet.** The Typhoon fee is 0. The derive returns its record as 18 public words,
or 72 while trading rules are in force, so whether an agent trades shows in the size of its records;
which agent it is does not. A trade shows its two tokens and amounts, as any swap does, without the
vault behind them. DeFi apps and real-world spending are not on BNB Chain yet.
