// The selected agent's open positions in DeFi apps, read from the chain with the cached viewing
// key only (nothing is signed). Swaps (AVNU, Ekubo) leave no position, so they are not here.
//
// Where each position lives (skill/typhoon-agentic-wallet/SKILL.md "Supported protocols", and
// docs/ARCHITECTURE.md "Apps through shadow accounts"):
//   - Vesu and Endur go through STRK20 adapters: what the agent gets back (a Vesu vToken, Endur's
//     xSTRK) comes back into the vault's private notes (core/protocols.ts vesuLend: tokenOut is the
//     vToken; endurStake: xSTRK). So these are read from the vault's private balance, decrypted
//     with the viewing key (the same balance the Funding page shows), and valued with each share
//     token's ERC-4626 convert_to_assets.
//   - Troves, Opus, SuperVega and ArcX are used from the vault's shadow account for each app
//     (StarkWare's Shadow Accounts; skill scripts/shadow.js). Its address comes from the vault and
//     its viewing key (vaultShadowAccount), and positions stay in it (scripts/apps.js header). The
//     reads below are the skill's own (scripts/apps.js), ported.
//   - OFFMARKET's positions are on Polymarket, on Polygon: the vault funds each bet's wallet through
//     the Privacy Bridge (SKILL.md). The wallets are found from the agent's own bridge outs (see
//     "OFFMARKET" below) and their positions read from Polymarket's public Data API.
//
// Where each app exists: the shadow-account apps are Starknet mainnet contracts (apps.js, "Checked
// on Starknet mainnet"; cli.js appShadow refuses any other chain), and so are Endur and Vesu's
// markets (core/protocols.ts MAINNET, VESU_MARKETS). On the end-to-end Sepolia deployment the only
// one is its test lending vault (networks.ts E2E_SEPOLIA: tvUSD, an ERC-4626 over tUSD).

import { type RpcProvider, hash, num } from "starknet"

import {
  MAINNET,
  SHADOW_ACCOUNTS_MAINNET,
  TyphoonReader,
  VESU_MARKETS,
  cctpChain,
  computeIdentityKey,
  decryptSpendState,
  protocolById,
  reservationHash,
  stateSlotId,
  vaultShadowAccount,
  vaultShadowCommitment,
} from "./core/index.ts"
import { spentBetween } from "./history"
import { E2E_SEPOLIA, findKnownToken } from "./networks"
import { decodeCairoString, parseDecimals } from "./token"

export type DefiAppId =
  "vesu" | "endur" | "troves" | "opus" | "supervega" | "arcx" | "offmarket"

export interface DefiApp {
  id: DefiAppId
  name: string
  /** What the app is, in plain words. */
  category: string
  /** The logo, under the app's public folder. */
  logo: string
  /** Not open to agents yet: shown as coming soon, and its positions are not read. */
  soon?: true
}

export const DEFI_APPS: readonly DefiApp[] = [
  {
    id: "vesu",
    name: "Vesu",
    category: "Lending",
    logo: "protocols/vesu.webp",
  },
  {
    id: "endur",
    name: "Endur",
    category: "Staking",
    logo: "protocols/endur.webp",
  },
  {
    id: "troves",
    name: "Troves",
    category: "Yield vaults",
    logo: "protocols/troves.webp",
    soon: true,
  },
  {
    id: "opus",
    name: "Opus",
    category: "Borrowing",
    logo: "protocols/opus.webp",
    soon: true,
  },
  {
    id: "supervega",
    name: "SuperVega",
    category: "Options",
    logo: "protocols/supervega.webp",
    soon: true,
  },
  {
    id: "arcx",
    name: "ArcX",
    category: "Points market",
    logo: "protocols/arcx.webp",
    soon: true,
  },
  {
    id: "offmarket",
    name: "OFFMARKET",
    category: "Prediction markets",
    logo: "protocols/offmarket.webp",
    soon: true,
  },
]

export interface PositionRow {
  key: string
  /** What it is, plainly: "Supplied on Vesu", "Borrowed on Opus". */
  label: string
  /** A plain extra line: "Earning interest", "Ready to collect". */
  detail?: string
  amount: bigint
  decimals: number
  symbol: string
  /** Its value in US dollars, when there is a price for it. */
  usd?: number
  /** debt: owed, so it counts against the total. */
  side: "asset" | "debt"
}

export interface AppPositions {
  id: DefiAppId
  /** ok: read (maybe no positions); unavailable: nothing to read here; error: the read failed. */
  state: "ok" | "unavailable" | "error"
  rows: PositionRow[]
  /** OFFMARKET's bets on Polymarket. */
  predictions?: Prediction[]
  /** A plain line about the app's positions as a whole (an Opus loan's health). */
  notes?: string[]
  /** Why there is nothing to read: the app isn't on this network. */
  reason?: "network" | "soon"
}

export interface PositionsInput {
  provider: RpcProvider
  chainId: string
  registry: string
  vault: bigint
  viewingKey: bigint
  /** The vault's private balance (its unspent notes), as the store read it. */
  balances: readonly { token: bigint; amount: bigint }[] | undefined
  /** The STRK20 pool (what the vault's get_pool returns), when read. */
  pool?: bigint
}

const hex = (x: bigint): string => num.toHex(x)
const U128 = (1n << 128n) - 1n
const u256 = (x: bigint): bigint[] => [x & U128, x >> 128n]
const fromU256 = (felts: bigint[], i: number): bigint =>
  (felts[i] ?? 0n) + ((felts[i + 1] ?? 0n) << 128n)

async function call(
  p: RpcProvider,
  to: bigint,
  entrypoint: string,
  calldata: bigint[] = []
): Promise<bigint[]> {
  const out = await p.callContract({
    contractAddress: hex(to),
    entrypoint,
    calldata: calldata.map(hex),
  })
  return out.map((x) => BigInt(x))
}

const balanceOf = async (
  p: RpcProvider,
  token: bigint,
  owner: bigint
): Promise<bigint> => fromU256(await call(p, token, "balance_of", [owner]), 0)

/** Runs `fn` over `items`, `width` at a time (public nodes limit bursts). */
async function batched<T, R>(
  items: readonly T[],
  width: number,
  fn: (x: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = []
  for (let i = 0; i < items.length; i += width)
    out.push(...(await Promise.all(items.slice(i, i + width).map(fn))))
  return out
}

// ---- Tokens and prices ------------------------------------------------------------------------

interface TokenMeta {
  symbol: string
  decimals: number
}
const tokenCache = new Map<string, Promise<TokenMeta>>()

/** A token's symbol and decimals: from the app's list when it has them, else read from the token. */
function tokenMeta(ctx: PositionsInput, token: bigint): Promise<TokenMeta> {
  const key = ctx.chainId + ":" + token.toString(16)
  let m = tokenCache.get(key)
  if (!m) {
    m = (async () => {
      const known = findKnownToken(ctx.chainId, ctx.registry, hex(token))
      const read = (e: string) =>
        ctx.provider.callContract({
          contractAddress: hex(token),
          entrypoint: e,
          calldata: [],
        })
      const decimals = known?.decimals ?? parseDecimals(await read("decimals"))
      if (decimals === undefined) throw new Error("unreadable token")
      let symbol = known?.symbol
      if (!symbol) {
        try {
          symbol = decodeCairoString(await read("symbol"))
        } catch {
          // No readable symbol.
        }
      }
      return { symbol: symbol || "tokens", decimals }
    })()
    m.catch(() => tokenCache.delete(key))
    tokenCache.set(key, m)
  }
  return m
}

/**
 * Dollars for `amount` of `token`, from the registry's own price (core/chain.ts priceOf: Ekubo's
 * average price, or a vault share's through its asset), as the guardrails use it. Undefined when
 * the registry has no price for the token.
 */
async function usdOf(
  reader: TyphoonReader,
  token: bigint,
  amount: bigint
): Promise<number | undefined> {
  try {
    const [{ priceX128 }, oracle] = await Promise.all([
      reader.priceOf(token, "latest"),
      reader.getPriceOracle("latest"),
    ])
    const usdcUnits = (amount * priceX128) >> 128n
    return Number(usdcUnits) / 10 ** oracle.usdcDecimals
  } catch {
    return undefined
  }
}

async function row(
  ctx: PositionsInput,
  reader: TyphoonReader,
  r: Omit<PositionRow, "decimals" | "symbol" | "usd"> & {
    token: bigint
    usd?: number
  }
): Promise<PositionRow> {
  const { token, ...rest } = r
  const [meta, usd] = await Promise.all([
    tokenMeta(ctx, token),
    r.usd !== undefined ? r.usd : usdOf(reader, token, r.amount),
  ])
  return { ...rest, decimals: meta.decimals, symbol: meta.symbol, usd }
}

// ---- Where each app is -------------------------------------------------------------------------

const isMainnet = (ctx: PositionsInput) => ctx.chainId === "SN_MAIN"
function isE2e(ctx: PositionsInput): boolean {
  try {
    return (
      ctx.chainId === "SN_SEPOLIA" &&
      BigInt(ctx.registry) === E2E_SEPOLIA.registry
    )
  } catch {
    return false
  }
}

/** Vesu's markets here: each share token and the token it lends. */
function vesuMarkets(
  ctx: PositionsInput
): { vToken: bigint; asset?: bigint }[] | undefined {
  if (isMainnet(ctx))
    return VESU_MARKETS.map((m) => ({ vToken: m.vToken, asset: m.asset }))
  // The test network's lending vault (its asset is read from it).
  if (isE2e(ctx)) return [{ vToken: E2E_SEPOLIA.tokens.tvUSD }]
  return undefined
}

// ---- Vesu and Endur: share tokens in the vault's private balance --------------------------------

async function readVesu(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  const markets = vesuMarkets(ctx)
  if (!markets)
    return { id: "vesu", state: "unavailable", rows: [], reason: "network" }
  if (!ctx.balances) throw new Error("balance not read")
  const held = ctx.balances.filter(
    (b) => b.amount > 0n && markets.some((m) => m.vToken === b.token)
  )
  const rows = await Promise.all(
    held.map(async (b) => {
      const market = markets.find((m) => m.vToken === b.token)!
      const [asset, assets] = await Promise.all([
        market.asset ?? call(ctx.provider, b.token, "asset").then((r) => r[0]),
        call(ctx.provider, b.token, "convert_to_assets", u256(b.amount)).then(
          (r) => fromU256(r, 0)
        ),
      ])
      return row(ctx, reader, {
        key: "vesu:" + hex(b.token),
        label: "Supplied on Vesu",
        detail: "Earning interest",
        token: asset,
        amount: assets,
        side: "asset",
      })
    })
  )
  return { id: "vesu", state: "ok", rows }
}

async function readEndur(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return { id: "endur", state: "unavailable", rows: [], reason: "network" }
  if (!ctx.balances) throw new Error("balance not read")
  const shares =
    ctx.balances.find((b) => b.token === MAINNET.XSTRK)?.amount ?? 0n
  if (shares === 0n) return { id: "endur", state: "ok", rows: [] }
  const strk = fromU256(
    await call(ctx.provider, MAINNET.XSTRK, "convert_to_assets", u256(shares)),
    0
  )
  return {
    id: "endur",
    state: "ok",
    rows: [
      await row(ctx, reader, {
        key: "endur",
        label: "Staked on Endur",
        detail: "Earning staking rewards",
        token: MAINNET.STRK,
        amount: strk,
        side: "asset",
      }),
    ],
  }
}

// ---- Shadow-account apps ----------------------------------------------------------------------

/** How many of an app's shadow accounts are looked at (the skill's --nonce, default 0). */
const SHADOW_NONCES = 4n

/**
 * The vault's shadow accounts for `app` that exist: the shadow account contract deploys one on its
 * first call (skill scripts/shadow.js shadowAccountState), and a position needs a call.
 */
async function shadowAccounts(
  ctx: PositionsInput,
  app: string
): Promise<bigint[]> {
  const nonces = Array.from({ length: Number(SHADOW_NONCES) }, (_, i) =>
    BigInt(i)
  )
  const found = await Promise.all(
    nonces.map(async (nonce) => {
      const commitment = vaultShadowCommitment(
        ctx.vault,
        ctx.viewingKey,
        SHADOW_ACCOUNTS_MAINNET,
        app,
        nonce
      )
      const [at] = await call(
        ctx.provider,
        SHADOW_ACCOUNTS_MAINNET,
        "get_shadow_account",
        [commitment]
      )
      const expected = vaultShadowAccount(
        ctx.vault,
        ctx.viewingKey,
        SHADOW_ACCOUNTS_MAINNET,
        app,
        nonce
      )
      return at !== 0n && at === expected ? expected : undefined
    })
  )
  return found.filter((a): a is bigint => a !== undefined)
}

// Troves (skill scripts/apps.js: trovesStrategies, trovesVault, trovesValue, trovesRequests).
const TROVES_API = "https://app.troves.fi/api/strategies"

interface TrovesStrategy {
  name: string
  vault: bigint
}

async function trovesStrategies(): Promise<TrovesStrategy[]> {
  const response = await fetch(TROVES_API, {
    headers: { accept: "application/json" },
  })
  if (!response.ok) throw new Error("Troves list unavailable")
  const body = (await response.json()) as {
    strategies?: {
      id?: string
      name?: string
      isRetired?: boolean
      contract?: { name?: string; address?: string }[]
    }[]
  }
  const out: TrovesStrategy[] = []
  for (const s of body.strategies ?? []) {
    const vault = s.contract?.find((c) => c.name === "Vault")?.address
    if (!s.id || !vault || s.isRetired) continue
    out.push({ name: s.name ?? s.id, vault: BigInt(vault) })
  }
  return out
}

async function functionNames(
  p: RpcProvider,
  address: bigint
): Promise<Set<string>> {
  const cls = (await p.getClassAt(hex(address))) as { abi?: unknown }
  const abi = (typeof cls.abi === "string" ? JSON.parse(cls.abi) : cls.abi) as
    | {
        type: string
        name?: string
        items?: { type: string; name?: string }[]
      }[]
    | undefined
  const names = new Set<string>()
  for (const entry of abi ?? []) {
    if (entry.type === "function" && entry.name) names.add(entry.name)
    if (entry.type === "interface")
      for (const item of entry.items ?? [])
        if (item.type === "function" && item.name) names.add(item.name)
  }
  return names
}

type TrovesKind =
  | { kind: "meta"; tokens: bigint[]; redeemRequest: bigint }
  | { kind: "erc4626" | "ekubo-cl" | "yolo"; tokens: bigint[] }

async function trovesKind(
  p: RpcProvider,
  vault: bigint
): Promise<TrovesKind | undefined> {
  const names = await functionNames(p, vault)
  if (
    names.has("request_redeem") &&
    names.has("claim_redeem") &&
    names.has("redeem_request")
  ) {
    const [[asset], [redeemRequest]] = await Promise.all([
      call(p, vault, "asset"),
      call(p, vault, "redeem_request"),
    ])
    return { kind: "meta", tokens: [asset], redeemRequest }
  }
  if (
    names.has("get_position_key") &&
    names.has("get_settings") &&
    names.has("withdraw")
  ) {
    const s = await call(p, vault, "get_settings")
    return { kind: "ekubo-cl", tokens: [s[5], s[6]] }
  }
  if (
    names.has("get_user_info") &&
    names.has("execute_swap") &&
    names.has("redeem")
  ) {
    const s = await call(p, vault, "get_settings")
    return { kind: "yolo", tokens: [s[0], s[1]] }
  }
  if (
    names.has("redeem") &&
    names.has("asset") &&
    names.has("deposit") &&
    names.has("convert_to_assets")
  ) {
    const [asset] = await call(p, vault, "asset")
    return { kind: "erc4626", tokens: [asset] }
  }
  return undefined
}

async function trovesValue(
  p: RpcProvider,
  account: bigint,
  vault: bigint,
  v: TrovesKind,
  shares: bigint
): Promise<{ token: bigint; amount: bigint }[]> {
  if (v.kind === "meta" || v.kind === "erc4626")
    return [
      {
        token: v.tokens[0],
        amount: fromU256(
          await call(p, vault, "convert_to_assets", u256(shares)),
          0
        ),
      },
    ]
  if (v.kind === "ekubo-cl") {
    const position = await call(p, vault, "convert_to_assets", u256(shares))
    return [
      { token: v.tokens[0], amount: fromU256(position, 2) },
      { token: v.tokens[1], amount: fromU256(position, 4) },
    ]
  }
  // UserYoloInfo (apps.js trovesValue): the account's own shares, so the whole of it.
  const info = await call(p, vault, "get_user_info", [account])
  return [
    { token: v.tokens[0], amount: fromU256(info, 4) },
    { token: v.tokens[1], amount: fromU256(info, 2) + fromU256(info, 12) },
  ]
}

async function readTroves(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return { id: "troves", state: "unavailable", rows: [], reason: "network" }
  const accounts = await shadowAccounts(ctx, "troves")
  if (!accounts.length) return { id: "troves", state: "ok", rows: [] }
  const p = ctx.provider
  const strategies = await trovesStrategies()
  const rows: PositionRow[] = []
  for (const account of accounts) {
    await batched(strategies, 6, async (s) => {
      const kind = await trovesKind(p, s.vault).catch(() => undefined)
      if (!kind) return
      const shares = await balanceOf(p, s.vault, account)
      if (shares > 0n) {
        const value = await trovesValue(p, account, s.vault, kind, shares)
        for (const v of value.filter((x) => x.amount > 0n))
          rows.push(
            await row(ctx, reader, {
              key: "troves:" + hex(account) + hex(s.vault) + hex(v.token),
              label: "Deposited on Troves",
              detail: s.name,
              token: v.token,
              amount: v.amount,
              side: "asset",
            })
          )
      }
      if (kind.kind === "meta") {
        // Withdrawal requests (an NFT each) not collected yet.
        const nft = kind.redeemRequest
        const [count, handled] = await Promise.all([
          balanceOf(p, nft, account),
          call(p, s.vault, "handled_epoch_len").then((r) => fromU256(r, 0)),
        ])
        for (let i = 0n; i < count && i < 100n; i++) {
          const id = fromU256(
            await call(p, nft, "token_of_owner_by_index", [
              account,
              ...u256(i),
            ]),
            0
          )
          const [info, due] = await Promise.all([
            call(p, nft, "id_to_info", u256(id)),
            call(p, s.vault, "due_assets_from_id", u256(id)),
          ])
          const ready = fromU256(info, 0) < handled
          rows.push(
            await row(ctx, reader, {
              key: "troves-req:" + hex(account) + hex(s.vault) + id.toString(),
              label: "Withdrawal from Troves",
              detail:
                (ready ? "Ready to collect" : "On its way") + " · " + s.name,
              token: kind.tokens[0],
              amount: fromU256(due, 0),
              side: "asset",
            })
          )
        }
      }
    })
  }
  return { id: "troves", state: "ok", rows }
}

// Opus (skill scripts/apps.js OPUS, opusTroves). Health is { threshold: Ray, ltv: Ray, value: Wad,
// debt: Wad } (lindy-labs/opus_contracts src/types.cairo, struct Health); get_trove_asset_balance
// returns the collateral amount in the token's own units (src/interfaces/IAbbot.cairo).
const OPUS = {
  abbot: 0x04d0bb0a4c40012384e7c419e6eb3c637b28e8363fb66958b60d90505b9c072fn,
  shrine: 0x0498edfaf50ca5855666a700c25dd629d577eb9afccdf3b5977aec79aee55adan,
  sentinel: 0x06428ec3221f369792df13e7d59580902f1bfabd56a81d30224f4f282ba380cdn,
}
const RAY = 10n ** 27n
const WAD = 10n ** 18n
const percent = (ray: bigint): string =>
  (Number((ray * 10_000n) / RAY) / 100).toFixed(1).replace(/\.0$/, "") + "%"
const wadUsd = (wad: bigint): number => Number((wad * 100n) / WAD) / 100

async function readOpus(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return { id: "opus", state: "unavailable", rows: [], reason: "network" }
  const accounts = await shadowAccounts(ctx, "opus")
  if (!accounts.length) return { id: "opus", state: "ok", rows: [] }
  const p = ctx.provider
  const yangs = await call(p, OPUS.sentinel, "get_yang_addresses")
  const collaterals = yangs.slice(1, 1 + Number(yangs[0]))
  const rows: PositionRow[] = []
  const notes: string[] = []
  for (const account of accounts) {
    const ids = await call(p, OPUS.abbot, "get_user_trove_ids", [account])
    for (const id of ids.slice(1, 1 + Number(ids[0]))) {
      const [health, deposits] = await Promise.all([
        call(p, OPUS.shrine, "get_trove_health", [id]),
        Promise.all(
          collaterals.map(async (token) => ({
            token,
            amount: (
              await call(p, OPUS.abbot, "get_trove_asset_balance", [id, token])
            )[0],
          }))
        ),
      ])
      const [threshold, ltv, value, debt] = health
      const held = deposits.filter((d) => d.amount > 0n)
      for (const d of held) {
        const r = await row(ctx, reader, {
          key: "opus:" + id + hex(d.token),
          label: "Collateral on Opus",
          token: d.token,
          amount: d.amount,
          side: "asset",
        })
        // No registry price: Opus's own value of the loan's collateral, when it is the only one.
        if (r.usd === undefined && held.length === 1) r.usd = wadUsd(value)
        rows.push(r)
      }
      if (debt > 0n) {
        // CASH (the Shrine's token). Without a registry price, Opus's own count: one CASH per dollar
        // of the loan, the way Opus measures it against the collateral's value.
        rows.push(
          await row(ctx, reader, {
            key: "opus-debt:" + id,
            label: "Borrowed on Opus",
            token: OPUS.shrine,
            amount: debt,
            side: "debt",
            usd: (await usdOf(reader, OPUS.shrine, debt)) ?? wadUsd(debt),
          })
        )
        notes.push(
          "Loan " +
            (ids[0] > 1n ? "#" + id + " " : "") +
            "uses " +
            percent(ltv) +
            " of what its collateral is worth. Opus can sell the collateral to repay it at " +
            percent(threshold) +
            "."
        )
      }
    }
  }
  return { id: "opus", state: "ok", rows, notes }
}

// SuperVega (skill scripts/apps.js SUPERVEGA_MANAGERS, supervegaMarket; cli.js "supervega markets").
const SUPERVEGA_MANAGERS: readonly bigint[] = [
  0x0703d905625d83dab4f9c9bcd20e07aae4a88e562d44e7a9afc275e4365e84dfn,
  0x065a5830105fcd1fa65516c75318a3ef07cf7af3e14459c367cda3c080c81c7an,
  0x00a9b69f1cb5caf5b69bc8c1792de277c15b21d287b91b933c4e0a1ab03a4a37n,
  0x0010ee44e5fa517d8de72763f0b8a7766681a037aab096a1b294628ab8abac4bn,
  0x06da13b947400ef287546cb067ab0fd24478770beb9b603c7cb31f8122b8c9f8n,
  0x04be13bdca4cc4c3bcf14f0d6a0cc77628f2bbd31caa2381e5f6c0b1bde5f4een,
  0x03ffc459ed70c102f711ad0d39b59a08ef61d9de086c3cffc4ae2acbf252abc7n,
  0x00a04d3fcb86006fb7a7b268700440711056f5203b096248e4947e327ca6d51fn,
  0x07bc234bd86f342b91242d3dc1989585c882cdcce26ff5f9f7c9b76a86607986n,
  0x03d37645fcfdea023da81390f9099ab93019d1b8d2d6fa7f6887715e488b4856n,
  0x0526ee18edf318b5299d07f660e5becae30b697f8cf39fc8b3a0ec9b553a2006n,
  0x075a45fe9d28549948c49c2f6927edfaf6efe15f570a0511cc12c17db8f695e4n,
  0x00dcf3bcd9af3bb9402224dd5e228c45f7ef3487b54692342298c1473418a094n,
  0x049e12ef056812cfc9abb935224e2acd5a46543542c602a66fc47148cb3fc920n,
  0x01f61caa3adb520103db224d6f1024847cc0edfcf74d1ba6d3ef03cf6466c148n,
  0x06720c60ca9e419aebba8c8b099dde95d5bef16089eed71c727021a5c2a88d88n,
  0x06927e5e76014f19109ba49c42b063e5f117307d5abcd1c53b30d4b1503ce75en,
  0x043244ab878c9a7fcb17e001a660eaa3d42e9094c17043420fa22b4d8423c0ffn,
  0x057616aa363ae0a91bd49385252e8c1e363b3f208a0dbcd90656e825ea308baan,
  0x0770d2d80e8bdc41822a11b076ac0153fb6f3dc59e48fe0ebd933684d61433e3n,
  0x0363e613f7a12c7d4059963dda21861d640b9795de0051964b5a007cf593efd2n,
  0x0652222bc0a577228a1106a2ee713c0627e3472eb42c71b3a51d2787001ca1e3n,
  0x01540e2eadf707cf272088bd1b9f6c247a2eebc5030e9943e8ee8a683b790c0dn,
  0x00e6319d95f148b99b796003e39dbda59e18feb1546cc3a9c750cbedfd3b8d51n,
  0x0019c8e2e2eb56e58392cfccc3fdce27f1cb6593a8ccbf6cdf4f79f7d0413150n,
  0x0289df4277346bf20d8c190b30ed8d9432686c594916292ac9e5588940393bbcn,
  0x0559c6471444abf6e280cf33af407dc2f69d77d07ab5a1ea631054be718e7ab3n,
  0x026ca196e1a027b5c9295a6ff19f105fb5ea65eac8aafa06e648c78338f42e11n,
  0x030bc236aacb6bedfd7d5f7a4b84302ab0be39daff963a93868602d45f2b7150n,
  0x05fe8cba7f0ccc662cbc762be97b917ff2e34f3fbdc0d837ce3c2c94e6b2cfd6n,
  0x026f706ff10e947c1793670d9ab64310add372a6164349c1bab01ab26341d6d1n,
  0x013dff43266d8e58ee0c7f261860d9bc543f187628b83e7e9bf1b565f397763en,
]

const DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
})

async function readSupervega(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return {
      id: "supervega",
      state: "unavailable",
      rows: [],
      reason: "network",
    }
  const accounts = await shadowAccounts(ctx, "supervega")
  if (!accounts.length) return { id: "supervega", state: "ok", rows: [] }
  const p = ctx.provider
  const series = (
    await batched(SUPERVEGA_MANAGERS, 8, async (manager) => {
      try {
        const d = await call(p, manager, "get_active_deployment")
        const [optionToken, orderBook, , expiry] = d
        if (optionToken === 0n || orderBook === 0n) return undefined
        const [[underlying], [quote]] = await Promise.all([
          call(p, optionToken, "get_underlying"),
          call(p, optionToken, "get_quote"),
        ])
        return {
          optionToken,
          expiry,
          strike: fromU256(d, 4),
          underlying,
          quote,
        }
      } catch {
        return undefined
      }
    })
  ).filter((s) => s !== undefined)
  const rows: PositionRow[] = []
  for (const account of accounts) {
    await batched(series, 8, async (s) => {
      const held = await balanceOf(p, s.optionToken, account)
      if (held === 0n) return
      const [under, quote, option] = await Promise.all([
        tokenMeta(ctx, s.underlying),
        tokenMeta(ctx, s.quote),
        tokenMeta(ctx, s.optionToken),
      ])
      const strike = Number(s.strike) / 10 ** quote.decimals
      rows.push({
        key: "supervega:" + hex(account) + hex(s.optionToken),
        label: "Option to buy " + under.symbol + " on SuperVega",
        detail:
          "At " +
          strike.toLocaleString("en-US", { maximumFractionDigits: 2 }) +
          " " +
          quote.symbol +
          " · expires " +
          DATE.format(new Date(Number(s.expiry) * 1000)),
        amount: held,
        decimals: option.decimals,
        symbol: held === 10n ** BigInt(option.decimals) ? "option" : "options",
        side: "asset",
      })
    })
  }
  void reader
  return { id: "supervega", state: "ok", rows }
}

// ArcX (skill scripts/apps.js ARCX, arcxMarkets, orderOf, arcxOpenOrders; cli.js "arcx orders").
const ARCX_ORDERBOOK =
  0x0089b3d18e9c0b1616ff334106707434224a00ed84567d0d05b1e25a76b36b02n
/** How many of the latest orders are looked at for the agent's open ones (the skill's scan). */
const ARCX_SCAN = 1000n

async function readArcx(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return { id: "arcx", state: "unavailable", rows: [], reason: "network" }
  const accounts = await shadowAccounts(ctx, "arcx")
  if (!accounts.length) return { id: "arcx", state: "ok", rows: [] }
  const p = ctx.provider
  const [next] = await call(p, ARCX_ORDERBOOK, "get_next_market_id")
  const ids = Array.from({ length: Math.max(0, Number(next) - 1) }, (_, i) =>
    BigInt(i + 1)
  )
  const markets = (
    await batched(ids, 8, (id) => call(p, ARCX_ORDERBOOK, "get_market", [id]))
  ).map((m) => ({
    id: m[0],
    base: m[1],
    quote: m[2],
    baseLot: fromU256(m, 3),
    quoteLot: fromU256(m, 5),
  }))
  const rows: PositionRow[] = []
  const points = [...new Set(markets.map((m) => m.base))]
  for (const account of accounts) {
    await batched(points, 8, async (token) => {
      const amount = await balanceOf(p, token, account)
      if (amount > 0n)
        rows.push(
          await row(ctx, reader, {
            key: "arcx-pts:" + hex(account) + hex(token),
            label: "Points held on ArcX",
            token,
            amount,
            side: "asset",
          })
        )
    })
  }
  const [nextOrder] = await call(p, ARCX_ORDERBOOK, "get_next_order_id")
  const first = nextOrder > ARCX_SCAN ? nextOrder - ARCX_SCAN : 1n
  const orderIds: bigint[] = []
  for (let id = nextOrder - 1n; id >= first; id--) orderIds.push(id)
  const orders = await batched(orderIds, 16, (id) =>
    call(p, ARCX_ORDERBOOK, "get_order", [id])
  )
  for (const o of orders) {
    const owner = o[2]
    const status = Number(o[12])
    const remaining = fromU256(o, 8)
    if (
      !accounts.includes(owner) ||
      !((status === 0 || status === 3) && remaining > 0n)
    )
      continue
    const market = markets.find((m) => m.id === o[1])
    if (!market) continue
    const buy = o[3] === 0n
    const pts = await tokenMeta(ctx, market.base)
    rows.push(
      buy
        ? await row(ctx, reader, {
            key: "arcx-o:" + o[0],
            label: "Waiting to buy " + pts.symbol + " on ArcX",
            detail: "Set aside until the order fills or is cancelled",
            token: market.quote,
            amount: remaining * fromU256(o, 4) * market.quoteLot,
            side: "asset",
          })
        : await row(ctx, reader, {
            key: "arcx-o:" + o[0],
            label: "Waiting to sell on ArcX",
            detail: "Set aside until the order fills or is cancelled",
            token: market.base,
            amount: remaining * market.baseLot,
            side: "asset",
          })
    )
  }
  return { id: "arcx", state: "ok", rows }
}

// ---- All of them ---------------------------------------------------------------------------------

// ---- OFFMARKET: the agent's predictions on Polymarket ------------------------------------------
//
// OFFMARKET funding is a Privacy Bridge bridge out to a Polygon address (SKILL.md "offmarket fund",
// cli.js offmarketCommand), made of two agent transactions (ARCHITECTURE.md "Bridging out"):
//   1. the reservation, a guarded transaction with a spend record: the pool's OpenNoteDeposited
//      { depositor: registry, token: USDC, note_id } and the registry's
//      reservations[note_id] = h(RESERVATION_TAG, vault, viewing_key, adapter, token, amount,
//      h(buy_params)) (registry.cairo settle_reservation, crypto.cairo reservation_hash);
//   2. the release, which burns through the outbound adapter: its BurnInitiated and Circle's
//      DepositForBurn carry the Polygon mint_recipient and the rest of buy_params.
// The reservation hash is keyed by the viewing key, so a burn is the agent's exactly when its
// buy_params hash to one of the agent's reservations. The Polygon addresses found that way are the
// wallets OFFMARKET trades from; their positions are public on Polymarket's Data API.

const STATE_ADVANCED = hash.getSelectorFromName("StateAdvanced")
const OPEN_NOTE_DEPOSITED = BigInt(
  hash.getSelectorFromName("OpenNoteDeposited")
)
const BURN_INITIATED = hash.getSelectorFromName("BurnInitiated")
const DEPOSIT_FOR_BURN = BigInt(hash.getSelectorFromName("DepositForBurn"))
/** How far after its proving block an agent transaction is looked for (as history.ts). */
const LANDING_BLOCKS = 300
const POLYMARKET_API = "https://data-api.polymarket.com/v2/positions"

export interface Prediction {
  key: string
  /** The market's question, as Polymarket titles it. */
  title: string
  icon?: string
  /** The side the agent holds ("Yes", "No", a team). */
  outcome: string
  shares: number
  /** What the shares are worth now, in dollars. */
  value: number
  /** Profit or loss so far, in dollars, when Polymarket has it. */
  pnl?: number
  /** The market ended in the agent's favor: the winnings can be collected. */
  claimable: boolean
}

interface Reserved {
  noteId: bigint
  amount: bigint
  block: number
}

/** The agent's bridge-out reservations, from its spend records (no signature: the viewing key). */
async function reservations(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<Reserved[]> {
  const registry = BigInt(ctx.registry)
  const identityKey = computeIdentityKey(ctx.vault, ctx.viewingKey, registry)
  let count = 0n
  while (await reader.isSlotWritten(stateSlotId(identityKey, count))) count++
  const indices = Array.from({ length: Number(count) }, (_, i) => BigInt(i))
  const states = await batched(indices, 8, async (i) =>
    decryptSpendState(
      identityKey,
      i,
      await reader.getStateSlot(stateSlotId(identityKey, i))
    )
  )
  // A reservation takes USDC out of the private balance (its amount counts against the limits).
  const usdc = indices.filter((i) =>
    spentBetween(
      i > 0n ? states[Number(i) - 1] : undefined,
      states[Number(i)]
    ).some((o) => o.token === MAINNET.USDC)
  )
  const found = await batched(
    usdc,
    4,
    async (i): Promise<Reserved | undefined> => {
      const slot = stateSlotId(identityKey, i)
      const proven = Number(states[Number(i)].lastBlock)
      const page = await ctx.provider.getEvents({
        address: hex(registry),
        keys: [[STATE_ADVANCED]],
        from_block: { block_number: proven },
        to_block: { block_number: proven + LANDING_BLOCKS },
        chunk_size: 1000,
      })
      const hit = page.events.find(
        (e) => e.data.length > 0 && BigInt(e.data[0]) === slot
      )
      if (!hit) return undefined
      const receipt = (await ctx.provider.getTransactionReceipt(
        hit.transaction_hash
      )) as unknown as {
        events: { from_address: string; keys: string[]; data: string[] }[]
      }
      for (const e of receipt.events) {
        if (ctx.pool !== undefined && BigInt(e.from_address) !== ctx.pool)
          continue
        // OpenNoteDeposited { depositor: key, token: key, note_id: key, amount: data }.
        if (e.keys.length < 4 || BigInt(e.keys[0]) !== OPEN_NOTE_DEPOSITED)
          continue
        if (
          BigInt(e.keys[1]) !== registry ||
          BigInt(e.keys[2]) !== MAINNET.USDC
        )
          continue
        return {
          noteId: BigInt(e.keys[3]),
          amount: BigInt(e.data[0] ?? 0),
          block: hit.block_number ?? proven,
        }
      }
      return undefined
    }
  )
  return found.filter((r): r is Reserved => r !== undefined)
}

/** Every Polygon address the agent bridged USDC out to (OFFMARKET's trading wallets among them). */
export async function polygonRecipients(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<string[]> {
  const reserved = await reservations(ctx, reader)
  if (!reserved.length) return []
  const hashes = new Set(
    (await batched(reserved, 8, (r) => reader.getReservation(r.noteId))).filter(
      (h) => h !== 0n
    )
  )
  const amounts = new Set(reserved.map((r) => r.amount))
  const adapter = protocolById("SN_MAIN", "bridge-out").adapter
  const polygon = BigInt(cctpChain("polygon").domain)
  const out = new Set<string>()
  const seen = new Set<string>()
  let matched = 0
  let token: string | undefined
  const from = Math.min(...reserved.map((r) => r.block))
  // The adapter's burns since the agent's first reservation (every vault's; few per day).
  for (let pages = 0; pages < 40 && matched < hashes.size; pages++) {
    const page = await ctx.provider.getEvents({
      address: hex(adapter),
      keys: [[BURN_INITIATED]],
      from_block: { block_number: from },
      to_block: "latest",
      chunk_size: 200,
      ...(token ? { continuation_token: token } : {}),
    })
    // BurnInitiated { mint_recipient: u256, amount: u256 }: only burns of a reserved amount.
    const mine = page.events.filter(
      (e) =>
        !seen.has(e.transaction_hash) &&
        amounts.has(BigInt(e.data[2] ?? 0) + (BigInt(e.data[3] ?? 0) << 128n))
    )
    for (const e of mine) seen.add(e.transaction_hash)
    const found = await batched(mine, 4, async (e) => {
      const receipt = (await ctx.provider.getTransactionReceipt(
        e.transaction_hash
      )) as unknown as {
        events: { keys: string[]; data: string[] }[]
      }
      const burn = receipt.events.find(
        (x) => x.keys.length >= 4 && BigInt(x.keys[0]) === DEPOSIT_FOR_BURN
      )
      if (!burn) return undefined
      // DepositForBurn: keys [burn_token, depositor, min_finality_threshold]; data [amount: u256,
      // mint_recipient: u256, destination_domain, destination_token_messenger: u256,
      // destination_caller: u256, max_fee: u256, hook_data].
      const d = burn.data.map((x) => BigInt(x))
      const amount = d[0] + (d[1] << 128n)
      const buyParams = [
        d[2],
        d[3],
        d[0],
        d[1],
        d[9],
        d[10],
        BigInt(burn.keys[3]),
        d[4],
      ]
      if (
        !hashes.has(
          reservationHash(
            ctx.vault,
            ctx.viewingKey,
            adapter,
            MAINNET.USDC,
            amount,
            buyParams
          )
        )
      )
        return undefined
      return { recipient: d[2] + (d[3] << 128n), domain: d[4] }
    })
    for (const f of found) {
      if (!f) continue
      matched++
      if (f.domain === polygon)
        out.add("0x" + f.recipient.toString(16).padStart(40, "0"))
    }
    token = page.continuation_token
    if (!token) break
  }
  return [...out]
}

interface PolymarketRow {
  token_id?: string
  condition_id?: string
  title?: string
  icon?: string
  outcome?: string
  status?: string
  current_size?: number
  current_value?: number
  total_pnl?: number
  unrealized_pnl?: number
  realized_pnl?: number
  redeemable?: boolean
}

/** One wallet's Polymarket positions (public, no key: docs.polymarket.com Data API v2). */
async function polymarketPositions(wallet: string): Promise<PolymarketRow[]> {
  const rows: PolymarketRow[] = []
  let cursor: string | null = null
  for (let pages = 0; pages < 10; pages++) {
    const url =
      POLYMARKET_API +
      "?user=" +
      wallet +
      "&limit=100" +
      (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")
    const res = await fetch(url)
    if (!res.ok) throw new Error("Polymarket " + res.status)
    const body = (await res.json()) as {
      data?: PolymarketRow[] | null
      pagination?: { next_cursor?: string | null }
    }
    rows.push(...(body.data ?? []))
    cursor = body.pagination?.next_cursor ?? null
    if (!cursor) break
  }
  return rows
}

const num0 = (x: unknown): number =>
  typeof x === "number" && Number.isFinite(x) ? x : 0

async function readOffmarket(
  ctx: PositionsInput,
  reader: TyphoonReader
): Promise<AppPositions> {
  if (!isMainnet(ctx))
    return {
      id: "offmarket",
      state: "unavailable",
      rows: [],
      reason: "network",
    }
  const wallets = await polygonRecipients(ctx, reader)
  const lists = await Promise.all(wallets.map(polymarketPositions))
  const predictions: Prediction[] = []
  for (const r of lists.flat()) {
    const shares = num0(r.current_size)
    const value = num0(r.current_value)
    // Open bets, and ended ones with winnings still to collect; lost or closed ones are gone.
    if (
      shares <= 0 ||
      r.status === "CLOSED" ||
      (r.status !== "OPEN" && value <= 0)
    )
      continue
    const pnl =
      typeof r.total_pnl === "number"
        ? r.total_pnl
        : typeof r.unrealized_pnl === "number"
          ? r.unrealized_pnl + num0(r.realized_pnl)
          : undefined
    predictions.push({
      key: "offmarket:" + (r.token_id ?? r.condition_id ?? predictions.length),
      title: r.title || "A Polymarket prediction",
      icon: r.icon || undefined,
      outcome: r.outcome || "",
      shares,
      value,
      pnl,
      claimable: r.redeemable === true && value > 0,
    })
  }
  predictions.sort((a, b) => b.value - a.value)
  return { id: "offmarket", state: "ok", rows: [], predictions }
}

const READERS: Record<
  DefiAppId,
  (ctx: PositionsInput, reader: TyphoonReader) => Promise<AppPositions>
> = {
  vesu: readVesu,
  endur: readEndur,
  troves: readTroves,
  opus: readOpus,
  supervega: readSupervega,
  arcx: readArcx,
  offmarket: readOffmarket,
}

/** Every app's positions; an app whose read fails is marked so, and the others still show. */
export async function readDefiPositions(
  ctx: PositionsInput
): Promise<AppPositions[]> {
  const reader = new TyphoonReader(ctx.provider, ctx.registry)
  return Promise.all(
    DEFI_APPS.map(async (app): Promise<AppPositions> => {
      if (app.soon) return { id: app.id, state: "unavailable", rows: [], reason: "soon" }
      try {
        return await READERS[app.id](ctx, reader)
      } catch {
        return { id: app.id, state: "error", rows: [] }
      }
    })
  )
}

/** The dollar total: what is held minus what is owed, of the rows that have a price. */
export function totalUsd(apps: readonly AppPositions[]): {
  usd: number
  unpriced: number
} {
  let usd = 0
  let unpriced = 0
  for (const a of apps)
    for (const r of a.rows) {
      if (r.usd === undefined) unpriced++
      else usd += r.side === "debt" ? -r.usd : r.usd
    }
  for (const a of apps) for (const p of a.predictions ?? []) usd += p.value
  return { usd, unpriced }
}

/** How many positions an app shows (token rows and predictions). */
export const positionCount = (a: AppPositions): number =>
  a.rows.length + (a.predictions?.length ?? 0)
