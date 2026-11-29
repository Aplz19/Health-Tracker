import assert from "node:assert/strict";
import { test } from "node:test";
import { aggregateNutrition, nutritionSeries } from "./nutrition";
import { settleAnalyticsRequest } from "./query";
import { readPages } from "../supabase/read-pages";
import { calculateStats } from "./stats";

test("recorded zero and signed measurements participate in analytics statistics", () => {
  assert.equal(calculateStats([NaN, Infinity]), null);
  assert.deepEqual(calculateStats([2, -1, 0]), { current: 0, average: 1 / 3, min: -1, max: 2, trend: -125 });
  assert.deepEqual(calculateStats([0]), { current: 0, average: 0, min: 0, max: 0, trend: null });
});

test("nutrition keeps explicit zero and omits unlogged, partial nutrient, and excluded days", () => {
  const food = {
    calories: 120, protein: 4, total_carbohydrates: 23, total_fat: 2,
    saturated_fat: null, trans_fat: null, polyunsaturated_fat: null, monounsaturated_fat: null,
    sodium: 0, fiber: 3, sugar: null, added_sugar: null, vitamin_a: null,
    vitamin_c: null, vitamin_d: null, calcium: null, iron: null,
  };
  const days = aggregateNutrition([
    { date: "2026-11-27", servings: 1, food },
    { date: "2026-11-25", servings: 2, food: [food] },
    { date: "2026-11-25", servings: 1, food: { ...food, fiber: null } },
  ], new Set(["2026-11-27"]));
  assert.deepEqual(nutritionSeries(days, "calories"), [{ date: "2026-11-25", value: 360 }]);
  assert.deepEqual(nutritionSeries(days, "sodium"), [{ date: "2026-11-25", value: 0 }]);
  assert.deepEqual(nutritionSeries(days, "fiber"), []);
});

test("reads a second page and does not report an incomplete result when a later page fails", async () => {
  const source = Array.from({ length: 203 }, (_, id) => ({ id }));
  const calls: number[] = [];
  const notes = await readPages("fixture", async (from, to) => {
    calls.push(from);
    return { data: source.slice(from, to + 1), error: null };
  });
  assert.deepEqual(calls, [0, 200]);
  assert.deepEqual(notes, source);

  await assert.rejects(readPages("fixture", async (from, to) => (
    from === 0 ? { data: source.slice(from, to + 1), error: null } :
      { data: null, error: { message: "second page unavailable" } }
  )), /Could not read fixture/);
});

test("a late result from a superseded range cannot publish or cache old values", async () => {
  const previousRange = new AbortController();
  const currentRange = new AbortController();
  const published: number[] = [];
  let finishPrevious!: (data: number) => void;
  const oldRead = new Promise<number>((resolve) => { finishPrevious = resolve; });
  const onError = (error: unknown) => assert.fail(String(error));
  const oldResult = settleAnalyticsRequest(previousRange.signal, oldRead, (value) => published.push(value), onError);
  previousRange.abort();
  await settleAnalyticsRequest(currentRange.signal, Promise.resolve(7), (value) => published.push(value), onError);
  finishPrevious(90);
  await oldResult;
  assert.deepEqual(published, [7]);
});
