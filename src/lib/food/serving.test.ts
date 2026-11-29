import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAllServingSizes } from "./serving";

test("label mass and volume retain their own amounts per serving", () => {
  const amounts = Object.fromEntries(
    parseAllServingSizes("250 mL (300 g)", 300).map(({ unit, amount }) => [unit, amount]),
  );
  assert.equal(amounts.ml, 250);
  assert.equal(amounts.g, 300);
  assert.equal(250 / amounts.ml, 1);
  assert.equal(150 / amounts.g, 0.5);
});

test("fluid ounces do not imply mass, and serving fractions are parsed", () => {
  assert.deepEqual(parseAllServingSizes("1 1/2 fl. oz.", null), [{ unit: "fl oz", amount: 1.5 }]);
  assert.deepEqual(parseAllServingSizes("1/2 liter", null), [{ unit: "l", amount: 0.5 }]);
  assert.deepEqual(parseAllServingSizes("0 g (1/0 lb)", null), []);
});

test("mass conversions use full precision", () => {
  const amounts = Object.fromEntries(
    parseAllServingSizes("1 oz", null).map(({ unit, amount }) => [unit, amount]),
  );
  assert.equal(amounts.oz, 1);
  assert.equal(amounts.g, 28.349523125);
});
