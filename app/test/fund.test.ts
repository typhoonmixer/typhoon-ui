import assert from "node:assert/strict"
import { test } from "node:test"
import { decryptAgentName, derivePublicKey } from "../src/lib/typhoon/core/index.ts"
import { FEE_MOVES, createAgentCalls, feeTopUp, fundCalls, depositPublicly, depositToAgent, fundVault, registerVault, walletRefusal, type VaultProofParams } from "../src/lib/typhoon/fund.ts"
import { heldDeposits, waitingAmount } from "../src/lib/typhoon/held-deposit.ts"

const E18 = 10n ** 18n
const TOKEN = 0x7001n
const STRK = 0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn
const VAULT = 0x7a01n
const POOL = 0x9001n
const OWNER_KEY = 0x0e1n

test("neither funding nor registration can send tokens or fee top-ups to the vault", async () => {
  let sends = 0
  const params = {
    provider: {
      callContract: async ({ entrypoint }: { entrypoint: string }) =>
        entrypoint === "get_agent_fee" ? [STRK, E18, 1n] : [0n],
    },
    wallet: { address: "0x123", execute: async () => { sends++ } },
    vault: VAULT, pool: POOL, registry: REGISTRY,
  } as unknown as VaultProofParams
  await assert.rejects(fundVault({ ...params, token: TOKEN, amount: E18, registered: false }), /Public funding is disabled/)
  await assert.rejects(registerVault(params), /Public funding is disabled/)
  assert.equal(sends, 0)
})

test("a public deposit moves the tokens and approves the pool in one wallet transaction, to a registered agent only", async () => {
  const calls = fundCalls({ deposits: [{ token: TOKEN, amount: E18 }], vault: VAULT, pool: POOL, chainId: "0x534e5f4d41494e", ownerPrivateKey: OWNER_KEY, ownerNonce: 0n })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].entrypoint, "transfer")
  assert.deepEqual((calls[0].calldata as string[]).map(BigInt), [VAULT, E18, 0n])
  assert.equal(BigInt(calls[1].contractAddress), VAULT)
  let sends = 0
  const params = {
    provider: { callContract: async () => ["0x0"] },
    wallet: { address: "0x123", execute: async () => { sends++ } },
    vault: VAULT, pool: POOL, registry: REGISTRY, token: TOKEN, amount: E18, registered: true,
  } as unknown as Parameters<typeof depositPublicly>[0]
  await assert.rejects(depositPublicly(params), /Finish setting up/)
  assert.equal(sends, 0)
})

test("STRK for the fees only when the vault runs low, then enough for a few moves, in whole STRK", () => {
  const typhoon = 95n * E18 / 10n
  // Holds this transaction's fee and one move's: nothing added (the paymaster pays the pool's fee).
  assert.equal(feeTopUp(2n * typhoon, typhoon), 0n)
  // Holds nothing: this transaction's fee and FEE_MOVES moves, rounded up to whole STRK.
  const need = typhoon + FEE_MOVES * typhoon
  const top = feeTopUp(0n, typhoon)
  assert.equal(top, 48n * E18)
  assert.ok(top >= need && top - need < E18 && top % E18 === 0n)
  // A little short: tops up to this transaction and FEE_MOVES moves.
  assert.equal(feeTopUp(2n * typhoon - 1n, typhoon), 29n * E18)
  // No fees at all: nothing.
  assert.equal(feeTopUp(0n, 0n), 0n)
})

const REGISTRY = 0x4e61n

test("creating an agent: the vault with its keys and its name, no wallet named", () => {
  const calls = createAgentCalls({
    registry: REGISTRY,
    chainId: "SN_SEPOLIA",
    ownerPrivateKey: OWNER_KEY,
    viewingPublicKey: 0x71e1n,
    agentPublicKey: 0xa6e7n,
    name: "Shopper",
  })
  assert.equal(calls.length, 1)
  assert.equal(BigInt(calls[0].contractAddress), REGISTRY)
  assert.equal(calls[0].entrypoint, "create_vault")
  // The new vault's owner public key and its keys, then the owner key's signature (no wallet
  // address anywhere).
  const create = (calls[0].calldata as string[]).map(BigInt)
  // A private agent: no wallet named (owner_address 0).
  assert.deepEqual(create.slice(0, 5), [derivePublicKey(OWNER_KEY), 0n, 0x71e1n, 0xa6e7n, 8n])
  // The name rides along, readable only with the owner key.
  assert.equal(decryptAgentName(OWNER_KEY, create.slice(5, 13)), "Shopper")
  assert.equal(decryptAgentName(0x0e2n, create.slice(5, 13)), undefined)
})

test("a linked agent names the owner's wallet in its creation", () => {
  const WALLET = 0xe1e1n
  const calls = createAgentCalls({
    registry: REGISTRY,
    chainId: "SN_SEPOLIA",
    ownerPrivateKey: OWNER_KEY,
    viewingPublicKey: 1n,
    agentPublicKey: 2n,
    name: "Auditor-friendly",
    ownerAddress: WALLET,
  })
  assert.equal(BigInt((calls[0].calldata as string[])[1]), WALLET)
})

// ---- Funding from the owner's wallet (depositToAgent) ----

const DEPOSIT = (amount: string) => ({ type: "deposit", token: "0x7001", amount })
const TRANSFER = (amount: string) => ({ type: "transfer", token: "0x7001", amount, recipient: "0x7a01" })

/** A wallet, a node and this browser's memory of what waits, as depositToAgent meets them. */
function funding(opts: { open?: boolean; refuse?: (actions: { type: string }[]) => unknown } = {}) {
  const requests: { type: string }[][] = []
  const steps: string[] = []
  const saved = new Map<string, string>()
  const store = {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
    removeItem: (k: string) => void saved.delete(k),
  }
  const held = heldDeposits(() => store, { chain: "SN_SEPOLIA", owner: 0x0e2n, vault: VAULT, token: TOKEN })
  const w = {
    requests, steps, saved, held,
    key: 123n,
    selected: true,
    open: opts.open ?? false,
    block: 1000,
    /** How a transaction ends: included, reverted, or not readable. */
    result: "ok" as "ok" | "reverted" | "unknown",
    refuse: opts.refuse,
    fund: (amount: bigint) =>
      depositToAgent({
        provider: {
          callContract: async ({ entrypoint, calldata }: { entrypoint: string; calldata: string[] }) => {
            assert.equal(entrypoint, "get_public_key")
            assert.equal(BigInt(calldata[0]), VAULT)
            return [String(w.key)]
          },
          // A block passes every time the node is asked.
          getBlockNumber: async () => w.block++,
          waitForTransaction: async () => {
            if (w.result === "unknown") throw new Error("timeout")
            const ok = w.result === "ok"
            return { isSuccess: () => ok, isReverted: () => !ok, revert_reason: "nope" }
          },
        } as unknown as VaultProofParams["provider"],
        wallet: {
          request: async (call) => {
            assert.equal(call.type, "wallet_strk20InvokeTransaction")
            const { actions } = call.params as { actions: { type: string }[] }
            requests.push(actions)
            const refusal = w.refuse?.(actions)
            if (refusal) throw refusal
            return { transaction_hash: `0xabc${requests.length}` }
          },
        },
        pool: POOL, vault: VAULT, token: TOKEN, decimals: 0, amount, viewingPublicKey: 123n,
        channelOpen: async () => w.open,
        held,
        stillSelected: () => w.selected,
        onStep: (s) => void (steps.at(-1) !== s.step && steps.push(s.step)),
        pollMs: 0,
      }),
  }
  return w
}

test("nothing is asked of the wallet for an unverified agent or a changed selection", async () => {
  const w = funding()
  w.key = 0n
  await assert.rejects(w.fund(17n), /registration/)
  w.key = 321n
  await assert.rejects(w.fund(17n), /registration/)
  w.key = 123n
  w.selected = false
  await assert.rejects(w.fund(17n), /changed/)
  assert.deepEqual(w.requests, [])
})

test("the first time only deposits; the next request sends it to the agent, once it can be spent", async () => {
  const w = funding()
  assert.deepEqual(await w.fund(17n), { hash: "0xabc1", deposited: 17n, sent: 0n })
  assert.deepEqual(w.requests, [[DEPOSIT("0x11")]])
  assert.equal(waitingAmount(w.held.read()), "17")
  const deposited = w.held.read()!.block
  assert.deepEqual(await w.fund(17n), { hash: "0xabc2", deposited: 0n, sent: 17n })
  assert.deepEqual(w.requests[1], [TRANSFER("0x11")])
  assert.ok(w.block > deposited + 10)
  assert.deepEqual(w.steps, ["wallet-send", "sending", "settling-in", "wallet-sign", "finishing"])
  // Sent: nothing waits.
  assert.equal(w.saved.size, 0)
})

test("once the channel is open one request deposits and sends", async () => {
  const w = funding({ open: true })
  assert.deepEqual(await w.fund(17n), { hash: "0xabc1", deposited: 17n, sent: 17n })
  assert.deepEqual(w.requests, [[DEPOSIT("0x11"), TRANSFER("0x11")]])
  assert.equal(w.saved.size, 0)
})

test("a channel that can't be read counts as closed", async () => {
  const w = funding()
  Object.defineProperty(w, "open", { get: () => { throw new Error("node down") } })
  await w.fund(17n)
  assert.deepEqual(w.requests, [[DEPOSIT("0x11")]])
})

test("a wallet that refuses to name both only deposits", async () => {
  const w = funding({ open: true, refuse: (a) => (a.length > 1 ? { code: 120, message: "An error occurred (PRIVACY_LEAK)" } : undefined) })
  assert.deepEqual(await w.fund(17n), { hash: "0xabc2", deposited: 17n, sent: 0n })
  assert.deepEqual(w.requests, [[DEPOSIT("0x11"), TRANSFER("0x11")], [DEPOSIT("0x11")]])
  assert.equal(waitingAmount(w.held.read()), "17")
})

test("only what's missing is deposited, and a smaller amount can be sent", async () => {
  const w = funding()
  await w.fund(10n)
  await w.fund(17n)
  assert.deepEqual(w.requests, [[DEPOSIT("0xa")], [DEPOSIT("0x7")]])
  assert.equal(waitingAmount(w.held.read()), "17")
  // The wallet took its fee out of the deposit: the owner sends a little less.
  w.refuse = () => ({ code: 119 })
  await assert.rejects(w.fund(17n), /fee comes out of your private balance/)
  w.refuse = undefined
  assert.equal((await w.fund(16n)).sent, 16n)
  assert.deepEqual(w.requests.at(-1), [TRANSFER("0x10")])
  assert.equal(w.saved.size, 0)
})

test("a transfer that isn't sent leaves the deposit waiting, and says so", async () => {
  const w = funding()
  await w.fund(17n)
  for (const [refusal, says] of [
    [{ code: 113 }, /You cancelled the private transfer.*Your deposit is safe/],
    [new Error("User abort"), /You cancelled the private transfer/],
    [{ code: 120 }, /more time/],
    [new Error("proving failed"), /didn’t go through.*Your deposit is safe/],
  ] as const) {
    w.refuse = () => refusal
    await assert.rejects(w.fund(17n), says)
    assert.equal(waitingAmount(w.held.read()), "17")
  }
  w.refuse = undefined
  w.result = "reverted"
  await assert.rejects(w.fund(17n), /didn’t go through.*Your deposit is safe/)
  assert.equal(waitingAmount(w.held.read()), "17")
  w.result = "ok"
  assert.equal((await w.fund(17n)).sent, 17n)
})

test("a deposit that reverted doesn't wait to be sent", async () => {
  const w = funding()
  w.result = "reverted"
  await assert.rejects(w.fund(17n), /nope/)
  assert.equal(w.saved.size, 0)
})

test("a result that couldn't be read is read first the next time, so nothing is paid twice", async () => {
  const w = funding()
  w.result = "unknown"
  await assert.rejects(w.fund(17n), /could not be read/)
  // The page can already offer it; until it's known, nothing else is asked of the wallet.
  assert.equal(waitingAmount(w.held.read()), "17")
  await assert.rejects(w.fund(17n), /isn’t confirmed yet/)
  assert.equal(w.requests.length, 1)
  w.result = "ok"
  // The deposit did go through: only the transfer is asked for.
  assert.equal((await w.fund(17n)).sent, 17n)
  assert.deepEqual(w.requests.slice(1), [[TRANSFER("0x11")]])

  // The same for the transfer: found done, not sent again.
  const again = funding()
  await again.fund(17n)
  again.result = "unknown"
  await assert.rejects(again.fund(17n), /could not be read/)
  again.result = "ok"
  assert.deepEqual(await again.fund(17n), { hash: "0xabc2", deposited: 0n, sent: 17n })
  assert.equal(again.requests.length, 2)
  assert.equal(again.saved.size, 0)

  // One that turned out to have failed changes nothing: the deposit still waits.
  const failed = funding()
  await failed.fund(17n)
  failed.result = "unknown"
  await assert.rejects(failed.fund(17n), /could not be read/)
  failed.result = "reverted"
  await assert.rejects(failed.fund(17n), /didn’t go through/)
  assert.equal(failed.requests.length, 3)
  assert.equal(waitingAmount(failed.held.read()), "17")
})

test("a wallet without STRK20 is told apart from its other refusals", async () => {
  const w = funding({ refuse: () => new Error("method not found") })
  await assert.rejects(w.fund(17n), /method not found/)
  assert.equal(walletRefusal(new Error("method not found")), "unsupported")
  assert.equal(walletRefusal({ code: 118, message: "An error occurred (NOT_REGISTERED)" }), "unregistered")
  assert.equal(walletRefusal(new Error("INSUFFICIENT_PRIVATE_BALANCE")), "short")
  assert.equal(walletRefusal({ code: 163, message: "An error occurred (UNKNOWN_ERROR)" }), undefined)
  assert.equal(walletRefusal(undefined), undefined)
})

test("what waits is kept per wallet, agent and token, and in the tab when the browser blocks storage", () => {
  const saved = new Map<string, string>()
  const store = {
    getItem: (k: string) => saved.get(k) ?? null,
    setItem: (k: string, v: string) => void saved.set(k, v),
    removeItem: (k: string) => void saved.delete(k),
  }
  const key = { chain: "SN_MAIN", owner: 1n, vault: 2n, token: 3n }
  const usdc = { amount: 12_500_000n, decimals: 6, block: 7, pending: { hash: "0x9", deposit: 500_000n, sent: 0n } }
  heldDeposits(() => store, key).write(usdc)
  assert.deepEqual(heldDeposits(() => store, key).read(), usdc)
  assert.equal(waitingAmount(usdc), "13")
  for (const other of [{ chain: "SN_SEPOLIA" }, { owner: 9n }, { vault: 9n }, { token: 9n }])
    assert.equal(heldDeposits(() => store, { ...key, ...other }).read(), undefined)
  for (const bad of ["{", "7", '{"amount":"x","decimals":6,"block":1}', '{"amount":"0x1","block":1}']) {
    saved.set([...saved.keys()][0], bad)
    assert.equal(heldDeposits(() => store, key).read(), undefined)
  }
  const blocked = heldDeposits(() => { throw new Error("SecurityError") }, key)
  assert.equal(blocked.read(), undefined)
  blocked.write(usdc)
  assert.deepEqual(blocked.read(), usdc)
  blocked.write(undefined)
  assert.equal(blocked.read(), undefined)
})
