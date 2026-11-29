import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../../app/api/admin/food-embeddings/route";
import {
  mapWithConcurrency,
  prepareFoodEmbeddingRows,
  summarizeFoodEmbeddingBackfill,
} from "./food-backfill";
import { generateEmbeddings } from "./openai";

const vector = (value: number) => Array<number>(1536).fill(value);

test("prepares deterministic canonical embedding inputs and hashes", () => {
  const [prepared] = prepareFoodEmbeddingRows([{
    id: "food-1",
    name: "Crunchwrap Supreme",
    brand: "Taco Bell",
    brand_slug: "taco-bell",
    search_aliases: ["tacobell"],
    variant_label: null,
    source_category: "Specialties",
    serving_size: "1 item",
    updated_at: "2026-07-10T00:00:00.000Z",
  }]);

  assert.match(prepared.input, /taco bell \| taco bell \| crunchwrap supreme/);
  assert.match(prepared.inputHash, /^[a-f0-9]{64}$/);
  assert.equal(
    prepareFoodEmbeddingRows([prepared.food])[0].inputHash,
    prepared.inputHash,
  );
});
test("bounded mapper preserves result order and never exceeds concurrency", async () => {
  let active = 0;
  let maximumActive = 0;
  const results = await mapWithConcurrency([1, 2, 3, 4, 5, 6], 3, async (value) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, 2));
    active -= 1;
    return value * 2;
  });

  assert.deepEqual(results, [2, 4, 6, 8, 10, 12]);
  assert.equal(maximumActive, 3);
});

test("backfill summary conservatively reports retries and remaining rows", () => {
  assert.deepEqual(
    summarizeFoodEmbeddingBackfill(3, 5, ["updated", "changed", "failed"]),
    { scanned: 3, updated: 1, changed: 1, failed: 1, has_more: true },
  );
  assert.deepEqual(
    summarizeFoodEmbeddingBackfill(2, 2, ["updated", "updated"]),
    { scanned: 2, updated: 2, changed: 0, failed: 0, has_more: false },
  );
});

test("provider response must contain every input index and a valid vector for each", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    assert.equal(JSON.parse(String(init.body)).encoding_format, "float");
    return Response.json(payload);
  });
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-openai-key";
  t.after(() => {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  });
  let payload: unknown = { data: [
    { index: 1, embedding: vector(2) },
    { index: 0, embedding: vector(1) },
  ] };
  assert.deepEqual(await generateEmbeddings(["first", "second"]), [vector(1), vector(2)]);

  for (const invalid of [
    null,
    { data: { length: 2 } },
    { data: [{ index: 0, embedding: vector(1) }] },
    ...[
      null,
      { index: 0, embedding: vector(2) },
      { index: 2, embedding: vector(2) },
      { index: 1.5, embedding: vector(2) },
      { index: "1", embedding: vector(2) },
      { index: 1 },
      { index: 1, embedding: [1, 2] },
      { index: 1, embedding: ["2", ...vector(2).slice(1)] },
      { index: 1, embedding: [null, ...vector(2).slice(1)] },
    ].map((badEntry) => ({ data: [{ index: 0, embedding: vector(1) }, badEntry] })),
  ]) {
    payload = invalid;
    await assert.rejects(generateEmbeddings(["first", "second"]), /Embedding response/);
  }
});

test("an invalid first page writes nothing, and cursor mode permits later work and explicit replay", async (t) => {
  const env = {
    CRON_SECRET: "fixture-cron-secret",
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.example",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service-role",
    OPENAI_API_KEY: "fixture-openai-key",
  };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }

  const foods = Array.from({ length: 101 }, (_, index) => ({
    id: `00000000-0000-0000-0000-${String(index + 1).padStart(12, "0")}`,
    name: index < 100 ? "early food" : "later food",
    updated_at: "2026-07-10T00:00:00.000Z",
  }));
  const firstPageLastId = foods[99].id;
  const writes = new Set<string>();
  let rejectEarlyFood = true;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "api.openai.com") {
      const { input: texts } = await request.json() as { input: string[] };
      const malformed = rejectEarlyFood && texts.includes("early food");
      return Response.json({
        data: texts.map((_, index) => ({
          index, embedding: malformed && index === 0 ? [] : vector(1),
        })),
      });
    }
    assert.equal(url.hostname, "fixture.example");
    assert.equal(url.pathname, "/rest/v1/foods");
    const id = url.searchParams.get("id");
    if (request.method === "GET") {
      assert.equal(url.searchParams.get("limit"), "100");
      const stale = foods.filter((food) => !writes.has(food.id) && (!id || food.id > id.slice(3)));
      return Response.json(stale.slice(0, 100), {
        headers: { "content-range": `0-${Math.min(stale.length, 100) - 1}/${stale.length}` },
      });
    }
    assert.equal(request.method, "PATCH");
    assert.equal(url.searchParams.get("updated_at"), "eq.2026-07-10T00:00:00.000Z");
    const { embedding } = await request.json();
    assert.deepEqual(embedding, vector(1));
    const foodId = id!.slice(3);
    writes.add(foodId);
    return Response.json({ id: foodId });
  });
  const call = (query = "") => POST(new Request(`https://tracker.example/api/admin/food-embeddings${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.CRON_SECRET}` },
  }));
  assert.equal((await call("?cursor=nonsense")).status, 400);
  const legacy = await call();
  assert.equal(legacy.status, 502);
  assert.deepEqual(await legacy.json(), { scanned: 100, updated: 0, changed: 0, failed: 100, has_more: true });

  const first = await call("?cursor=start");
  assert.equal(first.status, 502);
  assert.deepEqual(await first.json(), {
    scanned: 100, updated: 0, changed: 0, failed: 100, has_more: true, next_cursor: firstPageLastId,
  });
  assert.equal(writes.size, 0);

  const later = await call(`?cursor=${firstPageLastId}`);
  assert.equal(later.status, 200);
  assert.deepEqual(await later.json(), {
    scanned: 1, updated: 1, changed: 0, failed: 0, has_more: false, next_cursor: foods[100].id,
  });
  assert.equal(writes.size, 1);

  rejectEarlyFood = false;
  const replay = await call("?cursor=start");
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), {
    scanned: 100, updated: 100, changed: 0, failed: 0, has_more: false, next_cursor: firstPageLastId,
  });
  assert.equal(writes.size, 101);
});
