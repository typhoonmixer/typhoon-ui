import {
  AbiCoder,
  Wallet,
  getBytes,
  formatEther,
  getAddress,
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
  perWindow: string,
  recipient: string
) {
  const agent = new Wallet(randomBytesHex())
  const viewingKey = hexlify(randomBytes(31))
  const [commitment, cipher] = await sealPolicy(
    viewingKey,
    token,
    perTx,
    perWindow,
    recipient
  )
  return {
    agentKey: agent.privateKey,
    viewingKey,
    address: agent.address,
    args: [
      agent.address,
      keccak256(word(viewingKey)),
      commitment,
      cipher,
    ] as const,
  }
}

function randomBytesHex() {
  return hexlify(randomBytes(32))
}

const word = (n: string | number | bigint) => toBeHex(BigInt(n), 32)

async function policyKey(viewingKey: string) {
  const keyBytes = keccak256(
    concat([
      word("0x545950484f4f4e5f5632"),
      word("0x504f4c494359"),
      word(viewingKey),
    ])
  )
  return crypto.subtle.importKey(
    "raw",
    new Uint8Array(getBytes(keyBytes)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  )
}

export async function sealPolicy(
  viewingKey: string,
  token: string,
  perTx: string,
  perWindow: string,
  recipient: string
) {
  const max = parseEther(perTx)
  const total = parseEther(perWindow)
  if (max <= 0n || max >= 2n ** 128n || total < max || total >= 2n ** 128n)
    throw Error("LIMIT")
  const policy = [
    hexlify(randomBytes(31)),
    6,
    0,
    86400,
    0,
    recipient ? 2 : 0,
    1,
    token,
    max,
    total,
    ...Array(24).fill(0),
    ...(recipient ? [1, recipient, 0] : [0]),
    0,
  ]
  const abi = AbiCoder.defaultAbiCoder()
  const commitment = keccak256(abi.encode(["uint256[]"], [policy]))
  const key = await policyKey(viewingKey)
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
  return [commitment, concat([iv, new Uint8Array(encrypted)])] as const
}

// Only edit policy shapes this UI can represent. Preserve more complex skill policies.
export async function openPolicy(
  viewingKey: string,
  viewHash: string,
  commitment: string,
  cipher: string,
  token: string
) {
  if (keccak256(word(viewingKey)) !== viewHash) throw Error("SETUP")
  const bytes = getBytes(cipher)
  const data = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: new Uint8Array(bytes.slice(0, 12)),
      additionalData: new Uint8Array(getBytes(commitment)),
    },
    await policyKey(viewingKey),
    new Uint8Array(bytes.slice(12))
  )
  if (data.byteLength !== 36 * 32 && data.byteLength !== 38 * 32)
    throw Error("UNSUPPORTED")
  const abi = AbiCoder.defaultAbiCoder()
  const [p] = abi.decode(
    ["uint256[" + data.byteLength / 32 + "]"],
    new Uint8Array(data)
  )
  if (keccak256(abi.encode(["uint256[]"], [p])) !== commitment)
    throw Error("SETUP")
  if (
    !p[0] ||
    p[1] !== 6n ||
    p[2] !== 0n ||
    p[3] !== 86400n ||
    p[4] !== 0n ||
    p[6] !== 1n ||
    p[7] !== BigInt(token) ||
    !p[8] ||
    p[9] < p[8] ||
    p[9] >= 2n ** 128n ||
    p.slice(10, 34).some((x: bigint) => x !== 0n) ||
    (p[5] === 2n
      ? p.length !== 38 || p[34] !== 1n || !p[35] || p[36] || p[37]
      : p[5] !== 0n || p.length !== 36 || p[34] || p[35])
  )
    throw Error("UNSUPPORTED")
  return {
    perTx: formatEther(p[8]),
    perWindow: formatEther(p[9]),
    recipient: p.length === 38 ? getAddress(toBeHex(p[35], 20)) : "",
  }
}
