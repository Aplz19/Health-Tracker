import assert from "node:assert/strict";
import { test } from "node:test";
import { transformProduct } from "./client";

test("barcode nutrition scales each available nutrient to the declared mass", () => {
  const food = transformProduct({
    code: "12345678",
    serving_size: "30g",
    nutriments: {
      "energy-kcal_serving": 90,
      proteins_100g: 20,
      "trans-fat_serving": 0.1,
      "trans-fat_100g": 3,
      "polyunsaturated-fat_100g": 2,
      sodium_100g: 0,
      fiber_100g: 0,
      calcium_serving: 0.13,
    },
  }, "12345678");
  assert.equal(food.calories, 90);
  assert.equal(food.protein, 6);
  assert.equal(food.trans_fat, 0.1);
  assert.equal(food.polyunsaturated_fat, 0.6);
  assert.equal(food.sodium, 0);
  assert.equal(food.fiber, 0);
  assert.equal(food.sugar, null);
  assert.equal(food.calcium, 10);
});

test("barcode liquids use the declared volume basis without inventing grams", () => {
  const food = transformProduct({
    code: "12345678",
    serving_size: "250 ml",
    serving_quantity: "250",
    serving_quantity_unit: "ml",
    nutriments: { "energy-kcal_100g": 40, sugars_100g: 10 },
  }, "12345678");
  assert.equal(food.serving_size_grams, null);
  assert.equal(food.calories, 100);
  assert.equal(food.sugar, 25);
});

test("ambiguous mixed units require an OFF basis or per-serving amounts", () => {
  const food = transformProduct({
    code: "12345678",
    serving_size: "250 ml (300 g)",
    serving_quantity: 250,
    nutriments: { "energy-kcal_serving": 100, sodium_100g: 0.2 },
  }, "12345678");
  assert.equal(food.serving_size_grams, 300);
  assert.equal(food.calories, 100);
  assert.equal(food.sodium, null);
});

test("an unknown serving size cannot turn 100-unit calories into a zero-calorie bar", () => {
  assert.throws(() => transformProduct({
    code: "12345678", serving_size: "1 bar", nutriments: { "energy-kcal_100g": 350 },
  }, "12345678"), /cannot establish calories/);
});

test("a provider's explicit zero calories remain valid", () => {
  const food = transformProduct({
    code: "12345678", serving_size: "1 bar", nutriments: { "energy-kcal_serving": 0 },
  }, "12345678");
  assert.equal(food.calories, 0);
});
