// Whose agent it is must never show on-chain. A deposit publishes the wallet; opening a STRK20 channel
// publishes its recipient. So no transaction the app asks the owner's wallet for may do both. Here the
// wallet is the STRK20 SDK itself, on the SDK's own mock pool, carrying out the app's requests.
import assert from "node:assert/strict"
import { test } from "node:test"
import {
  ContractDiscoveryProvider,
  MockProofInvocationFactory,
  MockProofProvider,
  Mocknet,
} from "@starkware-libs/starknet-privacy-sdk/testing"
import { PrivateTransfers } from "../node_modules/@starkware-libs/starknet-privacy-sdk/dist/internal/private-transfers.js"
import { depositToAgent } from "../src/lib/typhoon/fund.ts"
import { heldDeposits } from "../src/lib/typhoon/held-deposit.ts"

const hex = (x: bigint) => `0x${x.toString(16)}`

/** An owner's wallet and a registered agent on a mock pool, and what each of the wallet's transactions says. */
async function world() {
  const net = new Mocknet()
  const env = net.initialize()
  const token = BigInt(env.ace)
  const owner = { address: BigInt(env.alice.address), key: BigInt(env.alice.privateKey) }
  const agent = { address: BigInt(env.carol.address), key: BigInt(env.carol.privateKey) }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sent: any[][] = []
  const discovery = new ContractDiscoveryProvider(net.pool)
  const mock = new MockProofInvocationFactory()
  const wallet = (user: { address: bigint; key: bigint }) =>
    new PrivateTransfers({
      account: { address: hex(user.address), signer: {} },
      viewingKeyProvider: { getViewingKey: async () => user.key },
      provingProvider: new MockProofProvider(net.pool),
      discoveryProvider: discovery,
      poolContractAddress: hex(net.poolAddress),
      proofInvocationFactory: {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        create: async (from: any, pool: any, actions: any, details: any) => {
          sent.push(actions)
          return mock.create(from, pool, actions, details)
        },
      },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const settle = async (built: any) => net.executeOutside(await built.execute())
  for (const user of [owner, agent]) await settle(wallet(user).build({ autoSetup: true }).register())
  sent.length = 0
  const saved = new Map<string, string>()
  const held = heldDeposits(
    () => ({ getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v), removeItem: (k) => void saved.delete(k) }),
    { chain: "SN_SEPOLIA", owner: owner.address, vault: agent.address, token }
  )
  let block = 100
  return {
    owner, agent, sent,
    balance: async () => {
      const { notes } = await discovery.discoverNotes(agent.address, agent.key)
      return (notes.get(token) ?? []).reduce((sum, n) => sum + BigInt(n.amount), 0n)
    },
    fund: (amount: bigint) =>
      depositToAgent({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        provider: { callContract: async () => ["123"], getBlockNumber: async () => block++, waitForTransaction: async () => ({ isSuccess: () => true }) } as any,
        wallet: {
          request: async (call) => {
            const { actions } = call.params as { actions: { type: string; amount: string; recipient?: string }[] }
            const built = wallet(owner)
              .build({ autoSetup: true, autoDiscover: { notes: "refresh", channels: "refresh" }, autoSelectNotes: "naive" })
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              .with(env.ace, (x: any) => {
                for (const a of actions)
                  x = a.type === "deposit" ? x.deposit({ amount: BigInt(a.amount) }) : x.transfer({ recipient: a.recipient, amount: BigInt(a.amount) })
                return x
              })
            await settle(built.surplusTo(hex(owner.address)))
            return { transaction_hash: hex(0xaa00n + BigInt(sent.length)) }
          },
        },
        pool: BigInt(net.poolAddress), vault: agent.address, viewingPublicKey: 123n, token, decimals: 0, amount, held,
        // What `channelOpen` reads: the channels to the agent, each under the address it comes from.
        channelOpen: async () => (await discovery.discoverNotes(agent.address, agent.key, { tokens: [1n] })).cursor.incomingChannels.has(owner.address),
        stillSelected: () => true,
        onStep: () => {},
        pollMs: 0,
      }),
    /** Who a transaction names: the wallet a deposit comes from, the recipient of a channel it opens. */
    names: (tx: { type: string; input: { recipient_addr?: string } }[]) =>
      new Set(tx.flatMap((a) => (a.type === "Deposit" ? [owner.address] : a.type === "OpenChannel" ? [BigInt(a.input.recipient_addr!)] : []))),
  }
}

test("no transaction names both the owner's wallet and the agent, the first time or later", async () => {
  const w = await world()
  assert.equal((await w.fund(40n)).sent, 0n)
  assert.equal(await w.balance(), 0n)
  assert.equal((await w.fund(40n)).sent, 40n)
  assert.equal(await w.balance(), 40n)
  assert.deepEqual(w.sent.map((tx) => [...w.names(tx)]), [[w.owner.address], [w.agent.address]])
  // The channel is open: one transaction does both, and names the wallet alone.
  assert.equal((await w.fund(5n)).sent, 5n)
  assert.equal(await w.balance(), 45n)
  assert.equal(w.sent.length, 3)
  assert.deepEqual([...w.names(w.sent[2])], [w.owner.address])
})
