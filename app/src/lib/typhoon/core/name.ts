// The agent's name, encrypted with the vault's owner key and stored in the vault
// (`TyphoonVault.get_name`). Only the owner reads it: the key never leaves their browser, and the
// agent never holds it.
//
//   stored  = [salt, c_0 … c_6]                                  NAME_LEN = 8 felts, always
//   p       = [byte length, w_0 … w_5]                          UTF-8, 31 bytes per word, ≤ 186
//   c_j     = p_j + poseidon(TYPHOON_AGENT_NAME:V1, o, salt, j)  (mod the field prime)
//
// The length is fixed, so a name's length is not public; a fresh salt per write keeps two writes
// of one name, or two names, from being compared.

import { type BigNumberish, num } from "starknet";
import { FELT_PRIME, NAME_LEN, TAGS } from "./constants.ts";
import { felt, poseidon, randomFelt } from "./crypto.ts";
import { TyphoonError } from "./guardrails.ts";

const big = (x: BigNumberish): bigint => BigInt(num.toHex(x));

const WORDS = NAME_LEN - 2; // 6 words of 31 bytes
export const MAX_NAME_BYTES = WORDS * 31; // 186

const mask = (ownerKey: bigint, salt: bigint, j: number): bigint =>
  poseidon([TAGS.AGENT_NAME, ownerKey, salt, BigInt(j)]);

export function encryptAgentName(ownerPrivateKey: BigNumberish, name: string, salt: bigint = randomFelt()): bigint[] {
  const bytes = new TextEncoder().encode(name);
  if (bytes.length > MAX_NAME_BYTES) throw new TyphoonError("TY_NAME_TOO_LONG", `${bytes.length} bytes`);
  const plain: bigint[] = [BigInt(bytes.length)];
  for (let w = 0; w < WORDS; w++) {
    let word = 0n;
    for (let i = 0; i < 31; i++) word = (word << 8n) | BigInt(bytes[w * 31 + i] ?? 0);
    plain.push(word);
  }
  const o = big(ownerPrivateKey);
  return [salt, ...plain.map((p, j) => felt(p + mask(o, salt, j)))];
}

/** The name, or undefined when these felts are not a name under this key (never set, another key). */
export function decryptAgentName(ownerPrivateKey: BigNumberish, stored: BigNumberish[]): string | undefined {
  if (stored.length !== NAME_LEN) return undefined;
  const [salt, ...cipher] = stored.map(big);
  if (salt === 0n) return undefined;
  const o = big(ownerPrivateKey);
  const plain = cipher.map((c, j) => felt(c - mask(o, salt, j)));
  const length = plain[0];
  if (length > BigInt(MAX_NAME_BYTES)) return undefined;
  const bytes: number[] = [];
  for (const word of plain.slice(1)) {
    if (word >= 1n << 248n || word >= FELT_PRIME) return undefined;
    for (let i = 30; i >= 0; i--) bytes.push(Number((word >> BigInt(8 * i)) & 0xffn));
  }
  // Every byte past the length is padding: anything else means a wrong key.
  if (bytes.slice(Number(length)).some((b) => b !== 0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes.slice(0, Number(length))));
  } catch {
    return undefined;
  }
}
