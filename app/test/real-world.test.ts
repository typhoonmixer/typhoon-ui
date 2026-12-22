// Real-world purchases: one wallet per service from the connect signature, the setup file that
// carries their seed, the guardrails' services (version 6, pinned against the Cairo contracts'
// vectors), the owner's approvals, the shopping profile, and the Real-world tab's draft rules.
import assert from "node:assert/strict"
import test from "node:test"

import { poseidon, derivePublicKey, sharedX, encryptGuardrailsWords, guardrailsCommitment } from "../src/lib/typhoon/core/crypto.ts"
import {
  LASO_SEED_TAG,
  LASO_WALLET_TAG,
  checksumAddress,
  evmAddressOfKey,
  lasoSeedFromSeed,
  serviceWalletAddress,
  serviceWalletKey,
} from "../src/lib/typhoon/core/evm.ts"
import {
  GUARDRAILS_FIXED_LEN,
  GUARDRAILS_MAX_LEN,
  MAINNET,
  MAX_SERVICES,
  SERVICES,
  TyphoonError,
  approvalFloorKey,
  approvalLink,
  approvalMessage,
  approvalSecret,
  approvalSlot,
  decodeGuardrails,
  decryptContacts,
  decryptProfile,
  encodeGuardrails,
  encryptGuardrails,
  findService,
  intentHash,
  type PurchaseIntent,
  parseApprovalHash,
  serviceMode,
  type Guardrails,
  defaultTradingRules,
} from "../src/lib/typhoon/core/index.ts"
import {
  defaultDraft,
  draftToGuardrails,
  draftToProfile,
  guardrailsToDraft,
  turnOffService,
  turnOnService,
} from "../src/lib/typhoon/guardrails.ts"
import { bridgeOutAdapter } from "../src/lib/typhoon/networks.ts"
import { poseidonHashMany } from "@scure/starknet"

test("each service has its own wallet from one Laso seed: poseidon(tag, r, s[, vault]), then (tag, seed, kind)", () => {
  const seed = { r: 0x1234n, s: 0x5678n }
  const laso = lasoSeedFromSeed(seed)
  assert.equal(laso, poseidon([LASO_SEED_TAG, 0x1234n, 0x5678n]))
  assert.equal(lasoSeedFromSeed({ ...seed, vaultIndex: 3n }), poseidon([LASO_SEED_TAG, 0x1234n, 0x5678n, 3n]))
  // Vault 0 is the seed without an index, like every other key (keys.ts).
  assert.equal(lasoSeedFromSeed({ ...seed, vaultIndex: 0n }), laso)
  assert.equal(serviceWalletKey(laso, 4), poseidon([LASO_WALLET_TAG, laso, 4n]))
  const wallets = SERVICES.map((s) => serviceWalletAddress(laso, s.kind))
  assert.equal(new Set(wallets).size, SERVICES.length)
  // Vectors the skill's scripts/evm.js derives the same (skill/test/services.test.mjs).
  assert.equal(serviceWalletAddress(laso, 1), "0x610dB96c9bc1ac1EAD5DC54e353cdF198b869eBb")
  assert.equal(serviceWalletAddress(laso, 4), "0x18a952d2Cc5b96118e85e1fDf4299eb4dA7013dF")
  // The well-known address of private key 1.
  assert.equal(evmAddressOfKey(1n), "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf")
  assert.equal(checksumAddress("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf"), "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf")
})

test("the setup file carries the Laso seed when the signature is in the tab", async () => {
  const { handoffEnv } = await import("../src/lib/typhoon/handoff.ts")
  const agent = { agentIndex: 0n, agentPrivateKey: 0x123n }
  const seed = lasoSeedFromSeed({ r: 1n, s: 2n })
  for (const chainId of ["SN_MAIN", "SN_SEPOLIA"]) {
    const file = handoffEnv({ chainId, registry: "0x1", pool: "0x2", rpcUrl: "" }, 0x3n, 0x4n, agent, undefined, seed)
    assert.match(file, new RegExp(`^TYPHOON_LASO_SEED=0x${seed.toString(16)}$`, "m"))
    assert.ok(!file.includes("TYPHOON_CARD_WALLET_KEY"))
  }
  const none = handoffEnv({ chainId: "SN_MAIN", registry: "0x1", pool: "0x2", rpcUrl: "" }, 0x3n, 0x4n, agent)
  assert.ok(!none.includes("TYPHOON_LASO_SEED"))
})

// contracts/src/tests/test_vectors.cairo's policy and constants.
const K = 0x7a017n
const R = 0xe9e3e7a1n
const SALT = 0x5a17n
const vectorPolicy: Guardrails = {
  expiryBlock: 0n,
  windowBlocks: 1000n,
  maxTxsPerWindow: 3,
  allowWithdraw: false,
  enforceAllowlist: true,
  tokenRules: [{ token: 0x05dcn, maxPerTx: 150n, maxPerWindow: 300n }],
  recipients: [0x0b0bn],
  recipientMaxUsdcPerTx: [20_000_000n],
  protocols: [0x0ad4n],
  usdcMaxPerTx: 100_000_000n,
  usdcMaxPerWindow: 250_000_000n,
  realWorld: [{ kind: 4, wallet: 0xca4dn, maxUsdcPerPurchase: 50_000_000n, autoMaxUsdc: 0n }],
}

test("version 6 encrypts exactly as the contracts do (test_vectors.cairo)", () => {
  const plaintext = encodeGuardrails(vectorPolicy)
  assert.equal(plaintext[0], 6n)
  assert.equal(plaintext.length, GUARDRAILS_FIXED_LEN + 2 + 1 + 4)
  const shared = sharedX(R, derivePublicKey(K))
  const ciphertext = encryptGuardrailsWords(plaintext, shared, SALT)
  assert.equal(poseidonHashMany(ciphertext), 0x00a053ec4a927569690c0e0c515e3b8226b1b047fc1a0a0cfa92fcc96a15199fn)
  assert.equal(
    guardrailsCommitment(shared, SALT, 0x0e1e1n, plaintext),
    0x07ca8204746752f325d71a0fd5dcd5a8666e06c5d198e3757ed8152d419e5b70n
  )
  assert.deepEqual(decodeGuardrails(plaintext), vectorPolicy)
  assert.equal(findService(vectorPolicy, 0xca4dn)?.kind, 4)
  assert.equal(findService(vectorPolicy, 0x0b0bn), undefined)
})

test("a version 5 policy still reads, without services; version 6 must carry its count", () => {
  const v5: Guardrails = { ...vectorPolicy }
  delete v5.realWorld
  const felts = encodeGuardrails(v5)
  assert.equal(felts.at(-1), 0n) // no services
  const old = [5n, ...felts.slice(1, -1)]
  assert.deepEqual(decodeGuardrails(old), v5)
  assert.throws(() => decodeGuardrails([5n, ...felts.slice(1)]), /TY_GUARDRAILS_BAD_LEN/)
  assert.throws(() => decodeGuardrails(felts.slice(0, -1)), /TY_GUARDRAILS_BAD_LEN/)
  assert.throws(() => decodeGuardrails([8n, ...felts.slice(1)]), /TY_GUARDRAILS_BAD_VERSION/)
  // Version 7 must end with its trading rules.
  assert.throws(() => decodeGuardrails([7n, ...felts.slice(1)]), /TY_GUARDRAILS_(BAD_LEN|MALFORMED)/)
})

test("services are checked as the derive checks them", () => {
  const sv = vectorPolicy.realWorld![0]
  const bad = (realWorld: Guardrails["realWorld"]) => () => encodeGuardrails({ ...vectorPolicy, realWorld })
  assert.throws(bad([{ ...sv, wallet: 2n ** 160n }]), TyphoonError)
  assert.throws(bad([{ ...sv, wallet: 0n }]), TyphoonError)
  assert.throws(bad([{ ...sv, kind: 0 }]), TyphoonError)
  assert.throws(bad([{ ...sv, maxUsdcPerPurchase: 0n, autoMaxUsdc: 0n }]), TyphoonError)
  assert.throws(bad([{ ...sv, autoMaxUsdc: sv.maxUsdcPerPurchase + 1n }]), TyphoonError)
  assert.throws(bad([sv, { ...sv, wallet: 0xbeefn }]), TyphoonError)
  assert.throws(bad([sv, { ...sv, kind: 5 }]), TyphoonError)
  const many = Array.from({ length: MAX_SERVICES + 1 }, (_, i) => ({ ...sv, kind: i + 1, wallet: 0x1000n + BigInt(i) }))
  assert.throws(bad(many), TyphoonError)
  // The longest guardrails: every recipient, every service and trading rules for 12 tokens.
  const full = encodeGuardrails({
    ...vectorPolicy,
    recipients: Array.from({ length: 100 }, (_, i) => 0x5000n + BigInt(i)),
    recipientMaxUsdcPerTx: [],
    realWorld: many.slice(0, MAX_SERVICES),
    trading: { ...defaultTradingRules(1_000_000_000n), tokens: Array.from({ length: 12 }, (_, i) => 0x7a00n + BigInt(i)) },
  })
  assert.equal(full.length, GUARDRAILS_MAX_LEN)
  assert.equal(serviceMode({ maxUsdcPerPurchase: 5n, autoMaxUsdc: 0n }), "ask")
  assert.equal(serviceMode({ maxUsdcPerPurchase: 5n, autoMaxUsdc: 2n }), "auto-up-to")
  assert.equal(serviceMode({ maxUsdcPerPurchase: 5n, autoMaxUsdc: 5n }), "auto")
})

test("approvals hash as the contracts do (test_vectors.cairo: purchase_approval_vectors)", () => {
  const wallet = 0xca4dn
  assert.equal(approvalSecret(K), 0x07bb7ab518dc0f22f2bb0a385e3f224a86cd7d21907d173a06fce7de675f6abcn)
  assert.equal(approvalSlot(K, wallet, 2n), 0x051c354e6dd2d99a33ce62ae1c8d9f8a596e7211bf93509757e7c40e639d9efen)
  assert.equal(approvalFloorKey(K, wallet), 0x031b993df16676de8ba5f4c69aed8e9e60d751d59671d04b3369834656ab26d6n)
  assert.equal(
    approvalMessage({
      chainId: "SN_SEPOLIA",
      registry: 0x0e1e1n,
      viewingKey: K,
      wallet,
      n: 2n,
      maxUsdc: 30_000_000n,
      expiresAt: 1_800_000_000n,
      intentHash: 0x1d3an,
    }),
    0x00a4a0af157bff128ac4b898211d047b3381fc4a5a26317379e0265553652ed2n
  )
})

test("an approval link carries the purchase, and its hash is what the owner signs", () => {
  const intent = { kind: 1, maxUsdc: 25_400_000n, order: "ord_0123456789ab", what: "US prepaid card, $25", where: "Bookshop · 2 books", note: "the books you asked for" }
  const link = approvalLink("https://app.typhoon.example/", { vault: 0xabcn, intent })
  assert.match(link, /^https:\/\/app\.typhoon\.example\/#\/approve\?r=[A-Za-z0-9_-]+$/)
  const back = parseApprovalHash(link.slice(link.indexOf("#")))!
  assert.equal(back.vault, 0xabcn)
  assert.deepEqual(back.intent, intent)
  assert.equal(intentHash(back.intent), intentHash(intent))
  // Anything changed is another purchase.
  assert.notEqual(intentHash({ ...intent, maxUsdc: 25_400_001n }), intentHash(intent))
  assert.notEqual(intentHash({ ...intent, where: "Another shop" }), intentHash(intent))
  // The skill computes the same (skill/test/services.test.mjs).
  assert.equal(intentHash(intent), 0x076c21d843e6d8731b702e62a9855a7a237bf784ca98a418a8dc06ba8c09c342n)
  // The product's link is signed too, and only an https page passes.
  const linked = { ...intent, link: "https://bookshop.example/books/123" }
  const linkedLink = approvalLink("https://app.typhoon.example/", { vault: 0xabcn, intent: linked })
  assert.deepEqual(parseApprovalHash(linkedLink.slice(linkedLink.indexOf("#")))!.intent, linked)
  assert.equal(intentHash(linked), 0x05ce2e954a2579fd1336e978cd603926469a5e98e598af9db3bc986f7fe2e039n)
  const pictured = { ...linked, image: "https://cdn.bookshop.example/123.jpg" }
  assert.equal(intentHash(pictured), 0x0327a15f7422b79392215e7b5cac0d8dc4709cba3c5a575bec043d5d615c19c9n)
  const picturedLink = approvalLink("https://app.typhoon.example/", { vault: 0xabcn, intent: pictured })
  assert.deepEqual(parseApprovalHash(picturedLink.slice(picturedLink.indexOf("#")))!.intent, pictured)
  // A photo without a link, or one that is not an https image, is refused when the owner opens it.
  const opened = (i: PurchaseIntent) => { const l = approvalLink("https://a.example", { vault: 1n, intent: i }); return parseApprovalHash(l.slice(l.indexOf("#"))) }
  assert.throws(() => opened({ ...intent, image: "https://cdn.example/x.jpg" }), /photo/)
  assert.throws(() => opened({ ...linked, image: "javascript:alert(1)" }), /photo/)
  // The delivery address (or that nothing is shipped) is signed and carried too.
  const shipped = { ...pictured, ship: "Ana Souza\nRua Augusta 1500, apto 42\nSão Paulo SP 01304-001\nBrazil" }
  assert.equal(intentHash(shipped), 0x0044e58bfb4e09d35c36face311e2af0feb5745c6cb7975e87ac3eb46b31037bn)
  assert.equal(intentHash({ ...pictured, digital: true }), 0x06bf956726698cd67004051e84e165ba3624f861bf95a00b694b50f47d331930n)
  assert.deepEqual(opened(shipped)!.intent, shipped)
  assert.deepEqual(opened({ ...pictured, digital: true })!.intent, { ...pictured, digital: true })
  assert.throws(() => opened({ ...shipped, digital: true }), /both delivered and digital/)
  for (const bad of ["javascript:alert(1)", "http://shop.example/x"])
    assert.throws(() => approvalLink("https://a.example", { vault: 1n, intent: { ...intent, link: bad } }) && parseApprovalHash(approvalLink("https://a.example", { vault: 1n, intent: { ...intent, link: bad } }).split("a.example/")[1]), /link/)
  assert.throws(() => parseApprovalHash("#/approve?r=bm90IGpzb24"))
  assert.equal(parseApprovalHash("#/approve"), undefined)
})

test("the shopping profile is saved after the names, and readers of names alone skip it", () => {
  const vk = 0x1234567n
  const owner = 0x99n
  const guardrails = { ...vectorPolicy, recipients: [0xb0bn], recipientMaxUsdcPerTx: [] }
  const profile = { deliveryAddress: "Ana Souza\nRua das Flores 12, apto 3\nSão Paulo 01310-000, Brasil", email: "ana@example.com" }
  const encrypted = encryptGuardrails({
    owner,
    vaultViewingPublicKey: derivePublicKey(vk),
    guardrails,
    contacts: [{ name: "Bob", address: 0xb0bn }],
    profile,
  })
  const read = { viewingKey: vk, encrypted, contacts: encrypted.contacts }
  assert.deepEqual(decryptProfile(read), profile)
  assert.deepEqual(decryptContacts({ ...read, recipients: guardrails.recipients }), [{ name: "Bob", address: 0xb0bn }])
  // No names: the profile alone.
  const alone = encryptGuardrails({ owner, vaultViewingPublicKey: derivePublicKey(vk), guardrails, profile })
  assert.deepEqual(decryptProfile({ viewingKey: vk, encrypted: alone, contacts: alone.contacts }), profile)
  // Too long for the registry.
  assert.throws(
    () => encryptGuardrails({ owner, vaultViewingPublicKey: derivePublicKey(vk), guardrails, profile: { deliveryAddress: "x".repeat(600) } }),
    /too long/
  )
})

const tokens = { decimalsOf: () => 6, nameOf: () => "USDC" }
const walletOf = (kind: number) => serviceWalletAddress(lasoSeedFromSeed({ r: 7n, s: 9n }), kind)

test("a service turns on asking every time, with the bridge and a USDC limit", () => {
  const bridgeOut = bridgeOutAdapter("SN_MAIN")!
  const d = defaultDraft()
  d.protocols = []
  const { usdcAdded } = turnOnService(d, 1, { bridgeOut, usdc: MAINNET.USDC })
  assert.equal(usdcAdded, true)
  assert.deepEqual(d.services, [{ kind: 1, maxPerPurchase: "50", mode: "ask", autoUpTo: "" }])
  assert.deepEqual(d.protocols, [`0x${bridgeOut.toString(16)}`])
  // No withdrawals and no list needed: a service's wallet is checked on its own.
  assert.equal(d.enforceAllowlist, false)
  const g = draftToGuardrails(d, 0n, tokens, { walletOf })
  assert.deepEqual(g.realWorld, [{ kind: 1, wallet: BigInt(walletOf(1)), maxUsdcPerPurchase: 50_000_000n, autoMaxUsdc: 0n }])
  turnOnService(d, 4, { bridgeOut, usdc: MAINNET.USDC })
  assert.deepEqual(d.services!.map((s) => s.kind), [1, 4])
  turnOffService(d, 1, { bridgeOut })
  assert.equal(d.protocols.length, 1)
  turnOffService(d, 4, { bridgeOut })
  assert.deepEqual(d.services, [])
  assert.deepEqual(d.protocols, [])
})

test("buying on its own needs the receipt email, and a delivery address for card services", () => {
  const d = defaultDraft()
  turnOnService(d, 1, {})
  d.services![0].mode = "auto"
  assert.throws(() => draftToGuardrails(d, 0n, tokens, { walletOf }), /email for receipts and the delivery address/)
  d.receiptEmail = "me@example.com"
  assert.throws(() => draftToGuardrails(d, 0n, tokens, { walletOf }), /delivery address/)
  d.deliveryAddress = "1 Main St"
  assert.equal(draftToGuardrails(d, 0n, tokens, { walletOf }).realWorld![0].autoMaxUsdc, 50_000_000n)
  d.services![0].mode = "auto-up-to"
  d.services![0].autoUpTo = "60"
  assert.throws(() => draftToGuardrails(d, 0n, tokens, { walletOf }), /can’t be more than/)
  d.services![0].autoUpTo = "20"
  const g = draftToGuardrails(d, 0n, tokens, { walletOf })
  assert.equal(g.realWorld![0].autoMaxUsdc, 20_000_000n)
  // Gift cards ship nothing: the email is enough.
  turnOnService(d, 3, {})
  d.services![1].mode = "auto"
  d.deliveryAddress = ""
  d.services![0].mode = "ask"
  assert.equal(draftToGuardrails(d, 0n, tokens, { walletOf }).realWorld![1].autoMaxUsdc, 50_000_000n)
  // Without the signature in the tab, the wallets are unknown: saving asks for it.
  assert.throws(() => draftToGuardrails(d, 0n, tokens), /Sign with your wallet/)
  assert.deepEqual(draftToProfile(d), { email: "me@example.com" })
  // And back: the saved guardrails as the tab shows them.
  const back = guardrailsToDraft(draftToGuardrails(d, 0n, tokens, { walletOf }), 0n, () => 6, [], { email: "me@example.com" })
  assert.deepEqual(back.services, [
    { kind: 1, maxPerPurchase: "50", mode: "ask", autoUpTo: "" },
    { kind: 3, maxPerPurchase: "50", mode: "auto", autoUpTo: "" },
  ])
  assert.equal(back.receiptEmail, "me@example.com")
})
