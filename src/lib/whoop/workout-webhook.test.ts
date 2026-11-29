import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/whoop/webhook/route";

test("workout webhook reconciles verified UUIDs and only changes the member cache", async (t) => {
  const base = "https://fixture.example";
  const secret = "fixture-signing-secret";
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: base,
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    WHOOP_CLIENT_SECRET: secret,
  });

  const id = "20000000-0000-4000-8000-000000000001";
  const otherId = "20000000-0000-4000-8000-000000000002";
  const user = "member-app-owner";
  const member = 456;
  const other = "another-app-user";
  const workout = {
    id, user_id: member, start: "2026-11-29T23:00:00Z", end: "2026-11-29T23:25:00Z",
    sport_id: 1, score: { strain: 9, average_heart_rate: 100, max_heart_rate: 140 },
  };
  let provider = Response.json(workout);
  const calls: string[] = [];
  const cache = new Map<string, unknown>([[`${other}/${id}`, { reserved: true }]]);
  const linkedHistory = { user_id: user, whoop_workout_id: id, notes: "My custom training notes" };

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const { hostname, pathname, searchParams } = new URL(request.url);
    calls.push(request.method + " " + pathname);
    if (hostname === "api.prod.whoop.com") {
      assert.equal(pathname, "/developer/v2/activity/workout/" + id);
      assert.equal(request.headers.get("authorization"), "Bearer fixture-access");
      return provider.clone();
    }
    assert.equal(hostname, "fixture.example");
    if (pathname === "/rest/v1/whoop_tokens") {
      if (searchParams.has("whoop_user_id")) {
        assert.equal(searchParams.get("whoop_user_id"), "eq." + member);
        return Response.json([{ user_id: user }]);
      }
      assert.equal(searchParams.get("user_id"), "eq." + user);
      return Response.json([{ access_token: "fixture-access", expires_at: new Date(Date.now() + 3600_000) }]);
    }
    // User-authored sessions and notes may not be queried or mutated by
    // a provider cache event. This fixture rejects any other table access.
    assert.equal(pathname, "/rest/v1/whoop_workouts");
    if (request.method === "DELETE") {
      assert.equal(searchParams.get("user_id"), "eq." + user);
      assert.equal(searchParams.get("whoop_workout_id"), "eq." + id);
      cache.delete(`${user}/${id}`);
      return new Response(null, { status: 204 });
    }

    assert.equal(request.method, "POST");
    assert.equal(searchParams.get("on_conflict"), "user_id,whoop_workout_id");
    const row = await request.json();
    assert.equal(row.user_id, user);
    assert.equal(row.whoop_workout_id, id);
    assert.equal(row.start_time, workout.start);
    assert.equal(row.end_time, workout.end);
    assert.equal(row.sport_id, 1);
    assert.equal(row.strain, 9);
    assert.equal(row.avg_hr, 100);
    assert.equal(row.max_hr, 140);
    assert.deepEqual(row.raw_data, workout);
    cache.set(`${user}/${id}`, row);
    return new Response(null, { status: 201 });
  });

  async function send(type: string, workoutId: unknown = id) {
    const body = JSON.stringify({ type, id: workoutId, user_id: member, trace_id: "fixture-trace" });
    const timestamp = String(Date.now());
    return POST(new NextRequest(base + "/api/whoop/webhook", {
      method: "POST", body, headers: {
        "x-whoop-signature-timestamp": timestamp,
        "x-whoop-signature": createHmac("sha256", secret).update(timestamp + body).digest("base64"),
      },
    }));
  }

  assert.equal((await send("workout.updated")).status, 200);
  assert.equal((await send("workout.updated")).status, 200);
  assert.equal(cache.size, 2);

  for (const mismatch of [{ ...workout, user_id: member + 1 }, { ...workout, id: otherId }]) {
    provider = Response.json(mismatch);
    assert.equal((await send("workout.updated")).status, 503);
    assert.equal(cache.size, 2);
  }

  provider = Response.json(workout);
  assert.equal((await send("workout.deleted")).status, 503);
  provider = new Response(null, { status: 500 });
  assert.equal((await send("workout.deleted")).status, 503);
  provider = new Response(null, { status: 404 });
  assert.equal((await send("workout.updated")).status, 503);
  assert.equal(cache.size, 2);

  assert.equal((await send("workout.deleted")).status, 200);
  assert.equal((await send("workout.deleted")).status, 200);
  assert.equal((await send("workout.updated")).status, 503);
  assert.deepEqual([...cache.keys()], [`${other}/${id}`]);
  assert.equal(linkedHistory.notes, "My custom training notes");
  assert.equal(linkedHistory.whoop_workout_id, id);

  const beforeSkipped = calls.length;
  assert.equal((await (await send("workout.deleted", 123)).json()).applied, false);
  assert.equal((await (await send("sleep.deleted")).json()).applied, false);
  assert.equal((await (await send("recovery.deleted")).json()).applied, false);
  assert.equal(calls.length, beforeSkipped);
});
