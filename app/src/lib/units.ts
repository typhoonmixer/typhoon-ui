// Token amounts: what the human types ("12.5") <-> base units the contracts compare (12500000).

export function parseUnits(value: string, decimals: number): bigint {
  const v = value.trim();
  if (!/^\d+(\.\d+)?$/.test(v)) throw new Error(`"${value}" is not an amount`);
  const [whole, frac = ""] = v.split(".");
  if (frac.length > decimals) throw new Error(`"${value}" has more than ${decimals} decimals`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

export function formatUnits(value: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const frac = (value % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac ? `${value / base}.${frac}` : `${value / base}`;
}
