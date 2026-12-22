// The agent's wallets on Base, one per real-world service (./services.js): Ethereum keys
// (secp256k1) derived from the Laso seed the human's setup file carries as TYPHOON_LASO_SEED (the
// app derives it from the owner's connect signature, app/src/lib/typhoon/core/evm.ts):
//
//   seed_v = rehash0(poseidon('TYPHOON_LASO_SEED:V1', r, s [, v]))     (in the app)
//   w_k    = rehash0(poseidon('TYPHOON_LASO_WALLET:V1', seed_v, k))    (k: the service's kind)
//   0xW_k  = keccak256(secp256k1_pub(w_k))[12:]
//
// Each wallet is its own Laso account (Laso signs a wallet in with SIWX) and pays Laso in USDC on
// Base with an x402 "exact" payment: an EIP-3009 `transferWithAuthorization` the agent signs and
// Laso submits, so the wallet never needs ETH. Everything here is built on @noble/curves and
// @noble/hashes, the libraries starknet.js already uses (no new code is downloaded).
//
// Signatures: EIP-191 `personal_sign` for the sign-in message, EIP-712 for the authorization.
// Both are RFC 6979 deterministic, low-s, as Ethereum wallets sign; skill/test/evm.test.mjs checks
// them against vectors computed with viem.
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { randomBytes } from "node:crypto";
import { TAGS } from "./constants.js";
import { poseidon } from "./crypto.js";
const enc = new TextEncoder();
const N = secp256k1.CURVE.n;
const toHex = (bytes) => Buffer.from(bytes).toString("hex");
const fromHex = (hex) => {
    const h = hex.replace(/^0x/, "");
    return Uint8Array.from(Buffer.from(h.length % 2 ? `0${h}` : h, "hex"));
};
const word = (n) => {
    if (n < 0n || n >= 1n << 256n)
        throw new Error("value out of uint256 range");
    return fromHex(n.toString(16).padStart(64, "0"));
};
const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
};
export const keccak = (data) => keccak_256(typeof data === "string" ? enc.encode(data) : data);
/** A wallet key (hex or decimal), checked to be a valid secp256k1 key. */
export function evmPrivateKey(text, what = "the wallet key") {
    const value = String(text ?? "").trim();
    if (!/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(value))
        throw new Error(`${what} is not a hex (0x...) or decimal number`);
    const key = BigInt(value);
    if (key <= 0n || key >= N)
        throw new Error(`${what} is not a valid secp256k1 key`);
    return key;
}
/** The Laso seed from the setup file (TYPHOON_LASO_SEED): a nonzero felt. */
export function lasoSeedOf(text) {
    const value = String(text ?? "").trim();
    if (!/^(0x[0-9a-fA-F]{1,64}|[0-9]{1,78})$/.test(value))
        throw new Error("TYPHOON_LASO_SEED is not a hex (0x...) or decimal number");
    const seed = BigInt(value);
    if (seed <= 0n || seed >= 2n ** 252n)
        throw new Error("TYPHOON_LASO_SEED is out of range");
    return seed;
}
/** The key of the agent's wallet for service `kind` (a Poseidon output: below secp256k1's order). */
export function serviceWalletKey(lasoSeed, kind) {
    let k = poseidon([TAGS.LASO_WALLET, lasoSeed, BigInt(kind)]);
    while (k === 0n)
        k = poseidon([k]);
    return k;
}
/** EIP-55: the address with the checksum casing wallets and SIWE expect. */
export function checksumAddress(address) {
    const lower = address.toLowerCase().replace(/^0x/, "");
    if (!/^[0-9a-f]{40}$/.test(lower))
        throw new Error(`not an EVM address: ${address}`);
    const hash = toHex(keccak(lower));
    let out = "0x";
    for (let i = 0; i < 40; i++)
        out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
    return out;
}
/** The address of a secp256k1 private key: the last 20 bytes of keccak256 of its public key. */
export function evmAddressOf(privateKey) {
    const pub = secp256k1.getPublicKey(privateKey, false); // 0x04 || x || y
    return checksumAddress(toHex(keccak(pub.slice(1)).slice(12)));
}
/** r || s || v (v = 27 or 28): the 65-byte signature Ethereum tools take, as 0x hex. */
function sign(digest, privateKey) {
    const sig = secp256k1.sign(digest, privateKey, { lowS: true });
    return `0x${sig.r.toString(16).padStart(64, "0")}${sig.s.toString(16).padStart(64, "0")}${(27 + sig.recovery).toString(16)}`;
}
/** EIP-191 `personal_sign` of a text message (what SIWE's `signMessage` signs). */
export function personalSign(privateKey, message) {
    const bytes = enc.encode(message);
    return sign(keccak(concat(enc.encode(`\x19Ethereum Signed Message:\n${bytes.length}`), bytes)), privateKey);
}
const DOMAIN_TYPE = keccak("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
const TRANSFER_WITH_AUTHORIZATION_TYPE = keccak("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)");
const addressWord = (a) => word(BigInt(checksumAddress(a)));
/** EIP-712 digest of USDC's `TransferWithAuthorization` (EIP-3009) in the token's domain. */
export function transferWithAuthorizationDigest(domain, message) {
    const separator = keccak(concat(DOMAIN_TYPE, keccak(domain.name), keccak(domain.version), word(BigInt(domain.chainId)), addressWord(domain.verifyingContract)));
    const struct = keccak(concat(TRANSFER_WITH_AUTHORIZATION_TYPE, addressWord(message.from), addressWord(message.to), word(BigInt(message.value)), word(BigInt(message.validAfter)), word(BigInt(message.validBefore)), word(BigInt(message.nonce))));
    return keccak(concat(fromHex("1901"), separator, struct));
}
export function signTransferWithAuthorization(privateKey, domain, message) {
    return sign(transferWithAuthorizationDigest(domain, message), privateKey);
}
/** A fresh EIP-3009 nonce (32 random bytes): each authorization can be used once. */
export function randomNonce() {
    return `0x${toHex(randomBytes(32))}`;
}
/** The EIP-4361 (SIWE) text a SIWX challenge asks the wallet to sign, as Laso's x402 library writes it. */
export function siweMessage(info, address, chainId) {
    const header = `${info.domain} wants you to sign in with your Ethereum account:\n${address}`;
    const fields = [`URI: ${info.uri}`, `Version: ${info.version}`, `Chain ID: ${chainId}`, `Nonce: ${info.nonce}`];
    if (info.issuedAt)
        fields.push(`Issued At: ${info.issuedAt}`);
    if (info.expirationTime)
        fields.push(`Expiration Time: ${info.expirationTime}`);
    if (info.notBefore)
        fields.push(`Not Before: ${info.notBefore}`);
    if (info.requestId !== undefined)
        fields.push(`Request ID: ${info.requestId}`);
    if (info.resources)
        fields.push(["Resources:", ...info.resources.map((r) => `- ${r}`)].join("\n"));
    const prefix = info.statement === undefined ? `${header}\n\n` : `${[header, info.statement].join("\n\n")}\n`;
    return [prefix, fields.join("\n")].join("\n");
}
// ------------------------------------------------------------------------------------------------
// Base, read over JSON-RPC (TYPHOON_BASE_RPC_URL, a public node by default). Only reads: the card
// wallet never sends a Base transaction (Laso submits its payments, Circle its mints).
export const BASE = {
    CHAIN_ID: 8453,
    NETWORK: "eip155:8453",
    /** Circle's native USDC on Base. */
    USDC: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    PUBLIC_RPC: "https://mainnet.base.org",
};
export class BaseReader {
    constructor(url = BASE.PUBLIC_RPC, send = fetch) {
        this.url = url;
        this.send = send;
        this.id = 0;
    }
    async call(method, params) {
        const res = await this.send(this.url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
        });
        if (!res.ok)
            throw new Error(`Base node answered HTTP ${res.status}`);
        const body = (await res.json());
        if (body.error)
            throw new Error(`Base node: ${body.error.message ?? JSON.stringify(body.error)}`);
        return body.result;
    }
    async checkChain() {
        const id = Number(BigInt(await this.call("eth_chainId", [])));
        if (id !== BASE.CHAIN_ID)
            throw new Error(`TYPHOON_BASE_RPC_URL serves chain ${id}, not Base (${BASE.CHAIN_ID})`);
    }
    /** USDC base units (6 decimals) the address holds on Base. */
    async usdcBalance(address) {
        const data = `0x70a08231${BigInt(address).toString(16).padStart(64, "0")}`; // balanceOf(address)
        return BigInt(await this.call("eth_call", [{ to: BASE.USDC, data }, "latest"]));
    }
    /** Whether USDC has used (or cancelled) this EIP-3009 authorization: `authorizationState(authorizer, nonce)`. */
    async authorizationUsed(authorizer, nonce) {
        const data = `0xe94a0102${BigInt(authorizer).toString(16).padStart(64, "0")}${BigInt(nonce).toString(16).padStart(64, "0")}`;
        return BigInt(await this.call("eth_call", [{ to: BASE.USDC, data }, "latest"])) !== 0n;
    }
}
/** USDC base units as dollars, "12.5" → "12.50". */
export function usdcText(units) {
    const neg = units < 0n;
    const v = neg ? -units : units;
    const cents = (v + 5000n) / 10000n;
    return `${neg ? "-" : ""}${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}
/** A dollar amount as typed ("24.99", "$25") in USDC base units; at most cents. */
export function usdcUnits(text) {
    const t = String(text).trim().replace(/^\$/, "");
    if (!/^\d+(\.\d{1,2})?$/.test(t))
        throw new Error(`"${text}" is not a dollar amount (like 24.99)`);
    const [whole, frac = ""] = t.split(".");
    return BigInt(whole) * 1000000n + BigInt(frac.padEnd(2, "0")) * 10000n;
}
