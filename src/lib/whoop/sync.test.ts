import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { POST } from "@/app/api/whoop/sync/route";
import { syncWhoopRange } from "./sync";
import type { WhoopDayData } from "./types";

test("manual and background sync upsert one complete cycle per user and day across pages", async (t) => {
  const url = "https://fixture.example";
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: url,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  };
  for (const [name, value] of Object.entries(env)) {
    const original = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (original === undefined) delete process.env[name];
      else process.env[name] = original;
    });
  }

  const user = { id: "fixture-user" };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const session = { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_at: expires, user };
  const cookie = "sb-fixture-auth-token=base64-" + Buffer.from(JSON.stringify(session)).toString("base64url");
  const cycles = [
    { id: 1, start: "2026-11-28T01:00:00Z", timezone_offset: "-06:00" },
    { id: 2, start: "2026-11-28T14:00:00Z", timezone_offset: "-06:00", score: { strain: 9 } },
    { id: 3, start: "2026-11-28T20:00:00Z", timezone_offset: "-06:00" },
    { id: 4, start: "2026-11-29T14:00:00Z", timezone_offset: "-06:00" },
  ];
  const recovery = { cycle_id: 2, sleep_id: "main", score: { recovery_score: 75 } };
  const sleeps = [
    { cycle_id: 2, id: "main", nap: false, score: { sleep_performance_percentage: 85 } },
    { cycle_id: 2, id: "nap", nap: true, score: { sleep_performance_percentage: 50 } },
  ];
  let records = [...cycles, cycles[1]];
  let written: (WhoopDayData & { user_id: string })[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const { pathname, searchParams } = new URL(req.url);
    switch (pathname) {
      case "/auth/v1/user":
        return Response.json(user);
      case "/rest/v1/whoop_tokens":
        return Response.json({ access_token: "fixture-whoop", expires_at: new Date(expires * 1000) });
      case "/developer/v2/cycle":
        return Response.json(searchParams.has("nextToken")
          ? { records: records.slice(2) }
          : { records: records.slice(0, 2), next_token: "page-two" });
      case "/developer/v2/recovery":
        return Response.json({ records: [recovery] });
      case "/developer/v2/activity/sleep":
        return Response.json({ records: sleeps });
      case "/rest/v1/whoop_data": {
        if (req.method === "GET") return Response.json([]);
        assert.equal(req.method, "POST");
        assert.equal(searchParams.get("on_conflict"), "user_id,date");
        written = await req.json();
        const keys = new Set(written.map((row) => row.user_id + "/" + row.date));
        if (keys.size !== written.length) {
          return Response.json({ code: "21000", message: "batch updates a row twice" }, { status: 400 });
        }
        return new Response(null, { status: 201 });
      }
      default:
        throw new Error("Unexpected request to " + pathname);
    }
  });

  function checkRows(expected: [string, number][]) {
    assert.ok(written.every((row) => row.user_id === user.id));
    assert.deepEqual(written.map((row) => [row.date, row.cycle_id]).sort(), expected);
    const day = written.find((row) => row.cycle_id === 2);
    assert.equal(day?.recovery_score, 75);
    assert.equal(day?.strain_score, 9);
    assert.equal(day?.sleep_id, "main");
    assert.equal(day?.sleep_score, 85);
  }

  const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY);
  for (const order of [records, [...records].reverse()]) {
    records = order;
    const response = await POST(new NextRequest("https://fixture.example/api/whoop/sync", {
      method: "POST", headers: { cookie }, body: JSON.stringify({ days: 7 }),
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).synced, 3);
    checkRows([["2026-11-27", 1], ["2026-11-28", 2], ["2026-11-29", 4]]);

    const result = await syncWhoopRange(db, user.id, "2026-11-27", "2026-11-29", "fixture-whoop");
    assert.equal(result.days, 2);
    checkRows([["2026-11-28", 2], ["2026-11-29", 4]]);
  }
});
