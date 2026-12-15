import assert from "node:assert/strict";
import { test } from "node:test";
import { formatUnits, parseUnits } from "../src/lib/units.ts";
test("units", () => {
  assert.equal(parseUnits("12.5", 6), 12_500_000n);
  assert.equal(parseUnits("1", 18), 10n ** 18n);
  assert.equal(parseUnits("0.000001", 6), 1n);
  assert.throws(() => parseUnits("0.0000001", 6));
  assert.throws(() => parseUnits("-1", 6));
  assert.throws(() => parseUnits("1e3", 6));
  assert.equal(formatUnits(12_500_000n, 6), "12.5");
  assert.equal(formatUnits(10n ** 18n, 18), "1");
  assert.equal(formatUnits(150n, 0), "150");
});
