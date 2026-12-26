// Whose agent it is must never show on-chain, on BNB as on Starknet (first-funding.test.ts). A deposit
// publishes the owner's wallet; the first private transfer to an agent opens a Veil channel, which
// publishes the agent. So one funding may settle both only once that channel is open. The app's own
// flow runs here against a pool kept in memory: it is given the derives' real arguments and hints, and
// writes what the contracts would. Only the proof is left out.
import assert from "node:assert/strict"
import { test } from "node:test"
import { CURVE } from "@scure/starknet"
import { FetchRequest, JsonRpcProvider, Wallet, dataSlice, getBytes, id, toUtf8Bytes } from "ethers"
import { BNB_PAYMASTER, POOL, RPC_URL, USDC, WBNB, ownerVeilKeyOf } from "../src/lib/typhoon/bnb/chain.ts"
import { BnbFundError, fundFromWallet } from "../src/lib/typhoon/bnb/fund.ts"
import * as veil from "../src/lib/typhoon/bnb/veil/crypto.js"
import { decodeDerive } from "../src/lib/typhoon/bnb/veil/derives.js"
import { feltAdd, poseidon } from "../src/lib/typhoon/bnb/veil/field.js"
import { PoolReader, httpRpc, spendableBalance } from "../src/lib/typhoon/bnb/veil/index.js"
import { heldDeposits } from "../src/lib/typhoon/held-deposit.ts"

const word = (x: bigint) => x.toString(16).padStart(64, "0")
const hex = (x: bigint) => `0x${x.toString(16)}`
const WEI = 10n ** 18n
const cents = (n: bigint) => (n * WEI) / 100n

const GETTERS = [
  "notes(uint256)", "nullifiers(uint256)", "lockedNote(uint256)", "reserveNullifiers(uint256)", "getReserve(uint256)",
  "channelMarkers(uint256)", "subchannelMarkers(uint256)", "viewingPublicKeys(uint256)", "recipientChannels(uint256,uint32)",
  "outgoingChannels(uint256)", "subchannels(uint256)",
]
const NAMES = new Map(GETTERS.map((g) => [id(g).slice(0, 10), g.split("(")[0]]))

/** A Veil pool in memory, the nodes and the paymaster in front of it, and whom each settle publishes. */
function world(asset = { address: WBNB, symbol: "WBNB", decimals: 18 }) {
  const TOKEN = BigInt(asset.address)
  const state = new Map<string, bigint[]>()
  const at = (name: string, ...keys: bigint[]) => `${name}:${keys.join(",")}`
  const put = (name: string, keys: bigint[], ...value: bigint[]) => void state.set(at(name, ...keys), value)
  const get = (name: string, ...keys: bigint[]) => state.get(at(name, ...keys)) ?? []
  const settles: { action: string; names: bigint[] }[] = []
  let block = 1000
  const flags = { refuse: undefined as string | undefined, blindChannels: false, poor: false }

  /** Opens the channel `sender` -> `recipient`: the pool lists it under the recipient's address. */
  function openChannel(sender: bigint, k: bigint, recipient: bigint, index: bigint, outgoing: bigint, r: bigint) {
    const key = get("viewingPublicKeys", recipient)[0]
    const ck = veil.channelKey(sender, k, recipient, key)
    // The recipient reads it with s = (its key · R).x; here s comes from r and the test's own keys.
    const s = keys.get(recipient)! * r % CURVE.n
    const shared = veil.publicViewingKey(s < CURVE.n / 2n ? s : CURVE.n - s)
    put("recipientChannels", [recipient, index],
      veil.publicViewingKey(r),
      feltAdd(ck, poseidon([veil.DOMAIN.CHANNEL_KEY_ENCRYPTION, shared])),
      feltAdd(sender, poseidon([veil.DOMAIN.CHANNEL_SENDER_ENCRYPTION, shared])))
    put("channelMarkers", [veil.channelMarker(sender, recipient, ck, key)], 1n)
    put("outgoingChannels", [veil.outgoingChannelId(sender, k, outgoing)], 1n, 1n)
  }
  function addNote(ck: bigint, owner: bigint, index: bigint, amount: bigint, salt: bigint) {
    put("notes", [veil.noteId(ck, TOKEN, index)], veil.encryptNoteAmount(ck, TOKEN, index, amount, salt))
    put("subchannelMarkers", [veil.subchannelMarker(owner, ck, TOKEN, get("viewingPublicKeys", owner)[0])], 1n)
    put("subchannels", [veil.subchannelId(ck, 0n)], 1n, 1n)
  }
  const keys = new Map<bigint, bigint>()
  function register(user: bigint, k: bigint, r = 7n) {
    keys.set(user, k)
    put("viewingPublicKeys", [user], veil.publicViewingKey(k))
    openChannel(user, k, user, 0n, 0n, r)
  }

  /** What the contracts write for one settled derive, and the addresses it publishes. */
  function settle(action: string, calldata: string): void {
    const { params: p, hints } = decodeDerive(calldata)
    if (action === "owner_register_viewing_key") {
      register(p.user, p.pvk)
      settles.push({ action, names: [p.user] })
    } else if (action === "owner_deposit") {
      const ck = veil.channelKey(p.owner, p.pvk, p.owner, get("viewingPublicKeys", p.owner)[0])
      addNote(ck, p.owner, hints[0], p.amount, p.noteSalt)
      settles.push({ action, names: [p.owner] })
    } else {
      const self = veil.channelKey(p.sender, p.pvk, p.sender, get("viewingPublicKeys", p.sender)[0])
      let total = 0n
      for (const input of hints.slice(5)) {
        const index = input & 0xffffffffn
        total += veil.readNoteAmount(self, TOKEN, index, get("notes", veil.noteId(self, TOKEN, index))[0]).amount
        put("nullifiers", [veil.nullifier(self, TOKEN, index, p.pvk)], 1n)
      }
      assert(total >= p.amount, "the transfer spends what the owner has")
      const key = get("viewingPublicKeys", p.recipient)[0]
      const ck = veil.channelKey(p.sender, p.pvk, p.recipient, key)
      const opens = !get("channelMarkers", veil.channelMarker(p.sender, p.recipient, ck, key))[0]
      if (opens) openChannel(p.sender, p.pvk, p.recipient, hints[2], hints[3], 11n)
      addNote(ck, p.recipient, hints[0], p.amount, p.recipientNoteSalt)
      if (total > p.amount) addNote(self, p.sender, hints[1], total - p.amount, p.changeNoteSalt)
      settles.push({ action, names: opens ? [p.recipient] : [] })
    }
  }

  function call(to: string, data: string): string {
    const args = data.slice(10).match(/.{64}/g)?.map((x) => BigInt("0x" + x)) ?? []
    // The wallet has the token, approved to the pool: the flow asks it only for signatures.
    if (BigInt(to) === TOKEN) return "0x" + word(flags.poor ? 1n : 1000n * WEI)
    assert.equal(BigInt(to), BigInt(POOL))
    const name = NAMES.get(dataSlice(data, 0, 4))
    assert(name, `the pool has no ${dataSlice(data, 0, 4)}`)
    if (name === "channelMarkers" && flags.blindChannels) throw new Error("header not found")
    const value = get(name, ...args)
    return "0x" + Array.from({ length: name === "getReserve" ? 9 : 3 }, (_, i) => word(value[i] ?? 0n)).join("")
  }
  function rpc({ id: n, method, params }: { id: number; method: string; params: never[] }) {
    const answer = (): unknown => {
      switch (method) {
        case "eth_chainId":
          return hex(97n)
        case "eth_blockNumber":
          return hex(BigInt(++block))
        case "eth_getBlockByNumber":
          return { number: params[0], timestamp: hex(BigInt(block)) }
        case "eth_call":
          return call((params[0] as { to: string }).to, (params[0] as { data: string }).data)
        case "eth_getTransactionReceipt":
          return {
            transactionHash: params[0], blockHash: id("block"), blockNumber: hex(BigInt(block)), transactionIndex: "0x0", from: WBNB, to: POOL,
            contractAddress: null, logs: [], logsBloom: "0x" + "00".repeat(256), gasUsed: "0x1", cumulativeGasUsed: "0x1", effectiveGasPrice: "0x1", status: "0x1", type: "0x0",
          }
      }
      throw new Error(`unexpected ${method}`)
    }
    try {
      return { jsonrpc: "2.0", id: n, result: answer() }
    } catch (e) {
      return { jsonrpc: "2.0", id: n, error: { code: -32000, message: (e as Error).message } }
    }
  }
  const node = (body: string) => {
    const asked = JSON.parse(body)
    return Array.isArray(asked) ? asked.map(rpc) : rpc(asked)
  }
  globalThis.fetch = (async (url: string, init: { body: string }) => {
    if (!String(url).startsWith(BNB_PAYMASTER)) return Response.json(node(init.body))
    const { action, statement } = JSON.parse(init.body)
    if (flags.refuse === action) return Response.json({ error: "REFUSED" }, { status: 400 })
    settle(action, statement.payload[0])
    return Response.json({ transactionHash: id(`tx${settles.length}`) })
  }) as typeof fetch
  FetchRequest.registerGetUrl(async (req) => ({
    statusCode: 200, statusMessage: "OK", headers: {}, body: toUtf8Bytes(JSON.stringify(node(Buffer.from(req.body!).toString()))),
  }))

  const root = "0x" + "5a".repeat(32)
  const wallet = new Wallet("0x" + "11".repeat(32), new JsonRpcProvider(RPC_URL, 97, { staticNetwork: true }))
  const owner = BigInt(wallet.address)
  const agents = [0xa1n, 0xb2n].map((x) => ({ address: x << 120n | 0x77n, key: x + 5n }))
  for (const a of agents) register(a.address, a.key)
  const saved = new Map<string, string>()
  const heldFor = (vault: bigint) =>
    heldDeposits(
      () => ({ getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v), removeItem: (k) => void saved.delete(k) }),
      { chain: "BNB_TESTNET", owner, vault, token: TOKEN }
    )
  const privateOf = async (user: bigint, k: bigint) => spendableBalance(await PoolReader.at(httpRpc(RPC_URL), POOL), user, k, TOKEN)
  return {
    agents, flags, settles, heldFor,
    ownerPrivate: () => privateOf(owner, ownerVeilKeyOf(root)),
    agentPrivate: (n: number) => privateOf(agents[n].address, agents[n].key),
    /** One click on the page; what it settled, and that it never named the wallet beside an agent. */
    async fund(n: number, amount: bigint) {
      const from = settles.length
      const vault = agents[n].address
      const run = fundFromWallet({
        raw: { request: async ({ params }: { params: string[] }) => wallet.signMessage(getBytes(params[0])) },
        signer: wallet,
        owner: wallet.address,
        root,
        vault: "0x" + vault.toString(16).padStart(40, "0"),
        token: asset,
        amount,
        held: heldFor(vault),
        reserved: agents.reduce((sum, a) => (a.address === vault ? sum : sum + (heldFor(a.address).read()?.amount ?? 0n)), 0n),
        prover: {
          warm: () => {},
          prove: async (job: { calldata: string }) => ({ statement: { chain_id: 97, pool: POOL, facts: [], payload: [job.calldata] }, envelope: "0x" }),
          close: () => {},
        },
        onStep: () => {},
        stillSelected: () => true,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any)
      const done = await run.then((r) => r, (e: unknown) => e as Error)
      const mine = settles.slice(from)
      const named = mine.flatMap((s) => s.names)
      assert(!(named.includes(owner) && agents.some((a) => named.includes(a.address))), "one funding named the wallet and an agent")
      return { ...(done instanceof Error ? { error: done } : done), actions: mine.map((s) => s.action.replace("owner_", "")) }
    },
  }
}

test("the first funding only deposits, sending it is a second step, and later ones do both at once", async () => {
  const w = world()
  const held = w.heldFor(w.agents[0].address)
  const first = await w.fund(0, cents(5n))
  assert.deepEqual([first.sent, first.actions], [0n, ["register_viewing_key", "deposit"]])
  assert.equal(held.read()?.amount, cents(5n))
  assert.equal(await w.ownerPrivate(), cents(5n))
  assert.equal(await w.agentPrivate(0), 0n)

  const second = await w.fund(0, cents(5n))
  assert.deepEqual([second.sent, second.actions], [cents(5n), ["private_transfer"]])
  assert.equal(held.read(), undefined)
  assert.equal(await w.agentPrivate(0), cents(5n))

  // The channel is open: a transfer publishes nobody any more, so nothing has to wait.
  const later = await w.fund(0, cents(2n))
  assert.deepEqual([later.sent, later.actions], [cents(2n), ["deposit", "private_transfer"]])
  assert.equal(held.read(), undefined)
  assert.equal(await w.agentPrivate(0), cents(7n))
  assert.equal(await w.ownerPrivate(), 0n)
})

test("sending less than what waits leaves the rest private, and it is used before a new deposit", async () => {
  const w = world()
  await w.fund(0, cents(5n))
  assert.deepEqual((await w.fund(0, cents(3n))).actions, ["private_transfer"])
  assert.equal(w.heldFor(w.agents[0].address).read(), undefined)
  assert.equal(await w.ownerPrivate(), cents(2n))
  assert.deepEqual((await w.fund(0, cents(6n))).actions, ["deposit", "private_transfer"])
  assert.equal(await w.ownerPrivate(), 0n)
  assert.equal(await w.agentPrivate(0), cents(9n))
})

test("what waits for one agent is never sent to another", async () => {
  const w = world()
  await w.fund(0, cents(5n))
  assert.deepEqual((await w.fund(1, cents(3n))).actions, ["deposit"])
  assert.equal(await w.ownerPrivate(), cents(8n))
  assert.deepEqual((await w.fund(1, cents(3n))).actions, ["private_transfer"])
  assert.equal(await w.agentPrivate(1), cents(3n))
  // Kept instead of sent, a deposit is free for any agent.
  w.heldFor(w.agents[0].address).write(undefined)
  assert.deepEqual((await w.fund(1, cents(5n))).actions, ["private_transfer"])
  assert.equal(await w.agentPrivate(1), cents(8n))
})

test("a channel that can't be read counts as closed", async () => {
  const w = world()
  await w.fund(0, cents(5n))
  await w.fund(0, cents(5n))
  w.flags.blindChannels = true
  assert.deepEqual((await w.fund(0, cents(1n))).actions, ["deposit"])
  w.flags.blindChannels = false
  assert.deepEqual((await w.fund(0, cents(1n))).actions, ["private_transfer"])
})

test("a transfer that fails keeps the deposit waiting, and one that already left isn't deposited again", async () => {
  const w = world()
  const held = w.heldFor(w.agents[0].address)
  await w.fund(0, cents(5n))
  w.flags.refuse = "owner_private_transfer"
  const failed = await w.fund(0, cents(5n))
  assert(failed.error instanceof BnbFundError)
  assert.match(failed.error.message, /safe in your own private balance/)
  assert.equal(held.read()?.amount, cents(5n))
  w.flags.refuse = undefined
  const waiting = held.read()
  assert.deepEqual((await w.fund(0, cents(5n))).actions, ["private_transfer"])

  held.write(waiting)
  const gone = await w.fund(0, cents(5n))
  assert(gone.error instanceof BnbFundError)
  assert.match(gone.error.message, /already left your private balance/)
  assert.deepEqual(gone.actions, [])
  assert.equal(held.read(), undefined)
})

test("any listed token is funded the same way, and only WBNB is wrapped from the wallet's BNB", async () => {
  const w = world({ address: USDC, symbol: "USDC", decimals: 18 })
  assert.deepEqual((await w.fund(0, cents(500n))).actions, ["register_viewing_key", "deposit"])
  assert.deepEqual((await w.fund(0, cents(500n))).actions, ["private_transfer"])
  assert.equal(await w.agentPrivate(0), cents(500n))
  w.flags.poor = true
  const short = await w.fund(0, cents(100n))
  assert(short.error instanceof BnbFundError)
  assert.match(short.error.message, /enough USDC/)
  assert.deepEqual(short.actions, [])
})
