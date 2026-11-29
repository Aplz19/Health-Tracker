import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { GET as cron } from "@/app/api/cron/whoop-sync/route";
import { fetchWorkouts } from "./client";
import { parseWhoopSyncInput, whoopLocalDayBounds } from "./sync-input";

test("WHOOP workout date bounds follow civil midnight and both DST transitions", () => {
  assert.deepEqual(whoopLocalDayBounds("2026-03-08", "America/Chicago"), {
    start: "2026-03-08T06:00:00.000Z", end: "2026-03-09T05:00:00.000Z",
  });
  assert.deepEqual(whoopLocalDayBounds("2026-11-01", "America/Chicago"), {
    start: "2026-11-01T05:00:00.000Z", end: "2026-11-02T06:00:00.000Z",
  });
  assert.deepEqual(whoopLocalDayBounds("2026-11-29", "Asia/Tokyo"), {
    start: "2026-11-28T15:00:00.000Z", end: "2026-11-29T15:00:00.000Z",
  });
});

test("WHOOP sync input keeps historical ranges and rejects malformed input", async () => {
  const request = (body?: string) => new Request("https://fixture.example", { method: "POST", body });
  assert.deepEqual(await parseWhoopSyncInput(request(), 30), { days: 30, timeZone: "UTC" });
  assert.deepEqual(await parseWhoopSyncInput(request('{"days":730,"timeZone":"America/Chicago"}'), 7),
    { days: 730, timeZone: "America/Chicago" });
  for (const body of ["[1]", "null", "bad", '{"days":731}', '{"days":0}', '{"days":1.5}', '{"days":"7"}', '{"timeZone":"unknown"}']) {
    assert.equal(await parseWhoopSyncInput(request(body), 7), null);
  }
});

test("WHOOP cron denies requests when the secret is unavailable", async () => {
  delete process.env.CRON_SECRET;
  const response = await cron(new NextRequest("https://fixture.example/api/cron/whoop-sync", {
    headers: { Authorization: "Bearer undefined" },
  }));
  assert.equal(response.status, 401);
});

test("WHOOP stops at a repeated pagination cursor and passes a request deadline", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "api.prod.whoop.com");
    assert.equal(url.pathname, "/developer/v2/activity/workout");
    assert.ok(init?.signal instanceof AbortSignal);
    assert.equal(url.searchParams.get("nextToken"), requests === 0 ? null : "fixture-cursor");
    requests++;
    return Response.json({ records: [], next_token: "fixture-cursor" });
  });
  await assert.rejects(fetchWorkouts("fixture-access", "2026-11-28", "2026-11-29"), /repeated a continuation token/);
  assert.equal(requests, 2);
});
