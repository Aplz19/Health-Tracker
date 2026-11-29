import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as runDailyCron } from "@/app/api/cron/daily-sync/route";
import { syncDailySummary } from "./aggregate";

const uri = "https://summaries.example.invalid";
const day = "2026-11-28";

test("an upstream source failure leaves the existing summary untouched", async (t) => {
  let attemptedWrites = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, uri);
    if (init?.method === "POST") attemptedWrites++;
    if (url.pathname.endsWith("/food_logs")) return readFailure("permission denied", "42501");
    return Response.json([]);
  });
  await withEnvironment({ NEXT_PUBLIC_SUPABASE_URL: uri, SUPABASE_SERVICE_ROLE_KEY: "local-test-key" }, async () => {
    await assert.rejects(syncDailySummary(day, "user-fixture"), /Could not read food logs/);
    assert.equal(attemptedWrites, 0);
  });
});

test("legacy note is kept when only the nutrition quality column is missing", async (t) => {
  let writtenData: Record<string, unknown> | undefined;
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, uri);
    if (url.pathname.endsWith("/daily_notes")) {
      if (url.searchParams.get("select")?.includes("nutrition_quality")) {
        return readFailure("column daily_notes.nutrition_quality does not exist", "42703");
      }
      return Response.json([{ note: "Synthetic note" }]);
    }
    if (url.pathname.endsWith("/daily_summaries")) {
      writtenData = JSON.parse(String(init?.body)).data;
    }
    return Response.json([]);
  });
  await withEnvironment({ NEXT_PUBLIC_SUPABASE_URL: uri, SUPABASE_SERVICE_ROLE_KEY: "local-test-key" }, async () => {
    const result = await syncDailySummary(day, "user-fixture");
    assert.equal(result.day_note, "Synthetic note");
    assert.equal(result.nutrition_quality, null);
    assert.equal(result.totals.calories, null);
    assert.deepEqual(writtenData, result);
  });
});

test("sums every page of standalone food logs and preserves unknown nutrients and recorded zero", async (t) => {
  let attemptedWrites = 0;
  const offsets: number[] = [];
  const logs = Array.from({ length: 203 }, (_, id) => ({
    id, date: day, food_id: id === 202 ? "legacy-item" : "modern-item", meal_id: null, servings: 2,
  }));
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, uri);
    if (url.pathname.endsWith("/food_logs")) {
      assert.equal(url.searchParams.get("order"), "id.asc");
      const from = Number(url.searchParams.get("offset"));
      const limit = Number(url.searchParams.get("limit"));
      offsets.push(from);
      return Response.json(logs.slice(from, from + limit));
    }
    if (url.pathname.endsWith("/foods")) {
      return Response.json([
        { id: "modern-item", calories: 10, protein: 0, sodium: 0, fiber: 3 },
        { id: "legacy-item", calories: 10, protein: 0, sodium: 0, fiber: null },
      ]);
    }
    if (init?.method === "POST") attemptedWrites++;
    return Response.json([]);
  });
  await withEnvironment({ NEXT_PUBLIC_SUPABASE_URL: uri, SUPABASE_SERVICE_ROLE_KEY: "local-test-key" }, async () => {
    const result = await syncDailySummary(day, "user-fixture");
    assert.deepEqual(offsets, [0, 200]);
    assert.equal(result.totals.calories, 4_060);
    assert.equal(result.totals.protein, 0);
    assert.equal(result.totals.sodium, 0);
    assert.equal(result.totals.fiber, null);
    assert.equal(attemptedWrites, 1);
  });
});

test("a missing food reference and a late failed page both prevent the summary write", async (t) => {
  let secondPageFails = false;
  let attemptedWrites = 0;
  const logs = Array.from({ length: 200 }, (_, id) => ({
    id, date: day, food_id: "missing-item", meal_id: null, servings: 1,
  }));
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, uri);
    if (url.pathname.endsWith("/food_logs")) {
      if (url.searchParams.get("offset") === "0") return Response.json(logs);
      if (secondPageFails) return readFailure("partial dataset", "42501");
    }
    if (init?.method === "POST") attemptedWrites++;
    return Response.json([]);
  });
  await withEnvironment({ NEXT_PUBLIC_SUPABASE_URL: uri, SUPABASE_SERVICE_ROLE_KEY: "local-test-key" }, async () => {
    await assert.rejects(syncDailySummary(day, "user-fixture"), /missing catalog food/);
    secondPageFails = true;
    await assert.rejects(syncDailySummary(day, "user-fixture"), /Could not read food logs/);
    assert.equal(attemptedWrites, 0);
  });
});

test("WHOOP adjacent-day lookup stays in the supported calendar at both boundaries", async (t) => {
  const filters: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    assert.equal(url.origin, uri);
    if (url.pathname.endsWith("/whoop_data")) filters.push(url.searchParams.get("or") ?? "");
    return Response.json([]);
  });
  await withEnvironment({ NEXT_PUBLIC_SUPABASE_URL: uri, SUPABASE_SERVICE_ROLE_KEY: "local-test-key" }, async () => {
    await syncDailySummary("0001-01-01", "user-fixture");
    await syncDailySummary("9999-12-31", "user-fixture");
    assert.match(filters[0], /date.gte.0001-01-01,date.lt.0001-01-03/);
    assert.match(filters[1], /date.gte.9999-12-30,date.lte.9999-12-31/);
  });
});

test("configuration guards reject before contacting Supabase", async (t) => {
  t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected network call"));
  await withEnvironment({
    NEXT_PUBLIC_SUPABASE_URL: uri,
    CRON_SECRET: undefined,
    SUPABASE_SERVICE_ROLE_KEY: undefined,
  }, async () => {
    await assert.rejects(syncDailySummary(day, "user-fixture"), /SUPABASE_SERVICE_ROLE_KEY/);
    const request = new NextRequest("http://localhost/api/cron/daily-sync");
    assert.equal((await runDailyCron(request)).status, 401);
  });
});

function readFailure(message: string, code: string) {
  return Response.json({ message, code }, { status: 400 });
}

async function withEnvironment(values: Record<string, string | undefined>, run: () => Promise<void>) {
  const before = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  function apply(entries: Record<string, string | undefined>) {
    for (const [key, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  apply(values);
  try {
    await run();
  } finally {
    apply(before);
  }
}
