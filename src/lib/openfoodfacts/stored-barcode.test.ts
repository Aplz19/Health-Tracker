import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findStoredBarcodeFood } from "./stored-barcode";

type Result = { data: unknown; error: { code: string; message: string } | null };

function mockReads(...results: Result[]) {
  const reads: Array<Array<[string, unknown]>> = [];
  const client = {
    from(table: string) {
      assert.equal(table, "foods");
      const filters: Array<[string, unknown]> = [];
      reads.push(filters);
      const query = {
        select: () => query,
        eq: (field: string, val: unknown) => { filters.push([field, val]); return query; },
        order: () => query,
        limit: () => query,
        maybeSingle: async () => results.shift(),
      };
      return query;
    },
  };
  return { admin: client as unknown as SupabaseClient, reads };
}

const active = { id: "food-1", source: "openfoodfacts", name: "Stored barcode", serving_size: "50 g" };
const missingActive = { data: null, error: { code: "42703", message: "column foods.is_active does not exist" } };

test("a canonical barcode lookup finds the active OFF product without changing source", async () => {
  const { admin, reads } = mockReads({ data: active, error: null });
  assert.equal((await findStoredBarcodeFood(admin, "12345678"))?.id, "food-1");
  assert.deepEqual(reads, [[["source", "openfoodfacts"], ["barcode", "12345678"], ["is_active", true]]]);
});

test("the legacy filter is used only when the active column is confirmed missing", async () => {
  const { admin, reads } = mockReads(missingActive, missingActive, { data: active, error: null });
  assert.equal((await findStoredBarcodeFood(admin, "12345678"))?.id, "food-1");
  assert.equal(reads.length, 3);
  assert.deepEqual(reads[2], [["source", "openfoodfacts"], ["barcode", "12345678"]]);
});

test("permissions errors surface without treating the barcode as unsaved", async () => {
  const error = { code: "42501", message: "permission denied" };
  const { admin, reads } = mockReads({ data: null, error });
  await assert.rejects(findStoredBarcodeFood(admin, "12345678"), (actual) => actual === error);
  assert.equal(reads.length, 1);
});
