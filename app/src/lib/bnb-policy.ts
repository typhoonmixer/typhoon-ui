import {
  AbiCoder,
  Wallet,
  getBytes,
  hexlify,
  concat,
  keccak256,
  parseEther,
  randomBytes,
  toBeHex,
} from "ethers"

// Same layout and AES-GCM envelope as the native EVM skill. Never give either key to the provider.
export async function prepareAgent(
  token: string,
  perTx: string,
  perDay: string,
  recipient: string,
  withdraw: boolean
) {
  const max = parseEther(perTx)
  const total = parseEther(perDay)
  if (max <= 0n || max >= 2n ** 128n || total < max || total >= 2n ** 248n)
    throw Error("LIMIT")
  const agent = new Wallet(randomBytesHex())
  const viewingKey = hexlify(randomBytes(31))
  const policy = [
    hexlify(randomBytes(31)),
    0,
    86400,
    0,
    (recipient ? 2 : 0) + Number(withdraw),
    1,
    token,
    max,
    total,
    ...Array(9).fill(0),
    ...(recipient ? [recipient] : []),
  ]
  const abi = AbiCoder.defaultAbiCoder()
  const commitment = keccak256(abi.encode(["uint256[]"], [policy]))
  const word = (n: string | number | bigint) => toBeHex(BigInt(n), 32)
  const keyBytes = keccak256(
    concat([
      word("0x545950484f4f4e5f5631"),
      word("0x504f4c494359"),
      word(viewingKey),
    ])
  )
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(getBytes(keyBytes)),
    "AES-GCM",
    false,
    ["encrypt"]
  )
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv,
      additionalData: new Uint8Array(getBytes(commitment)),
    },
    key,
    new Uint8Array(getBytes(concat(policy.map(word))))
  )
  return {
    agentKey: agent.privateKey,
    viewingKey,
    address: agent.address,
    args: [
      agent.address,
      keccak256(word(viewingKey)),
      commitment,
      concat([iv, new Uint8Array(encrypted)]),
    ] as const,
  }
}

function randomBytesHex() {
  return hexlify(randomBytes(32))
}
