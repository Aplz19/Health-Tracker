import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { GET, POST } from "@/app/api/whoop/sync/route";
import { syncWhoopRange } from "./sync";
import { wakeDate } from "./daily-cycles";
import type { WhoopSleep, WhoopDayData } from "./types";

test("manual and background sync upsert one complete cycle per user and day across pages", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-29T16:00:00Z") });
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
    { id: 2, start: "2026-11-29T04:00:00Z", timezone_offset: "-06:00", score: { strain: 9 } },
    { id: 3, start: "2026-11-28T03:00:00Z", timezone_offset: "-06:00" },
    { id: 4, start: "2026-11-29T14:00:00Z", timezone_offset: "-06:00" },
  ];
  const recovery = { cycle_id: 2, sleep_id: "main", score: { recovery_score: 75 } };
  const priorRecovery = { cycle_id: 3, sleep_id: "previous-night", score: { recovery_score: 55 } };
  const sleeps = [
    { cycle_id: 2, id: "main", nap: false, end: "2026-11-29T14:00:00Z", timezone_offset: "-06:00", score: { sleep_performance_percentage: 85 } },
    { cycle_id: 2, id: "nap", nap: true, end: "2026-11-30T15:00:00Z", timezone_offset: "-06:00", score: { sleep_performance_percentage: 50 } },
    { cycle_id: 3, id: "previous-night", nap: false, end: "2026-11-28T13:00:00Z", timezone_offset: "-06:00", score: { sleep_performance_percentage: 70 } },
  ];
  let fetchedSleeps = sleeps;
  const stored = new Map<string, Partial<WhoopDayData>>([
    ["2026-11-28", {
      date: "2026-11-28", cycle_id: 2, recovery_score: 75, updated_at: "2026-11-29T14:15:00Z",
      raw_data: { cycle: cycles[1], recovery, sleep: sleeps[0] },
    }],
  ]);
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
        return Response.json({ records: [recovery, priorRecovery] });
      case "/developer/v2/activity/sleep":
        return Response.json({ records: fetchedSleeps });
      case "/rest/v1/whoop_data": {
        if (req.method === "GET") {
          assert.equal(searchParams.get("user_id"), "eq." + user.id);
          return Response.json([...stored.values()]);
        }
        assert.equal(req.method, "POST");
        assert.equal(searchParams.get("on_conflict"), "user_id,date");
        written = await req.json();
        const keys = new Set(written.map((row) => row.user_id + "/" + row.date));
        if (keys.size !== written.length) {
          return Response.json({ code: "21000", message: "batch updates a row twice" }, { status: 400 });
        }
        for (const row of written) stored.set(row.date, row);
        return new Response(null, { status: 201 });
      }
      default:
        throw new Error("Unexpected request to " + pathname);
    }
  });

  async function readDay(date: string) {
    const response = await GET(new NextRequest(url + "/api/whoop/sync?date=" + date, { headers: { cookie } }));
    assert.equal(response.status, 200);
    return (await response.json()).data as WhoopDayData | null;
  }
  // The phone can read an old misplaced record correctly before its first re-sync.
  assert.equal(await readDay("2026-11-28"), null);
  assert.equal((await readDay("2026-11-29"))?.date, "2026-11-29");
  assert.equal((await readDay("2026-11-29"))?.recovery_score, 75);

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
    checkRows([["2026-11-27", 1], ["2026-11-28", 3], ["2026-11-29", 2]]);

    const result = await syncWhoopRange(db, user.id, "2026-11-27", "2026-11-29", "fixture-whoop");
    assert.equal(result.days, 3);
    checkRows([["2026-11-27", 1], ["2026-11-28", 3], ["2026-11-29", 2]]);
    assert.equal((await readDay("2026-11-28"))?.cycle_id, 3);
    assert.equal((await readDay("2026-11-28"))?.recovery_score, 55);
    assert.equal((await readDay("2026-11-29"))?.cycle_id, 2);
  }
  // If the sleep endpoint omits the edge of a later fetch, the archived
  // wake time still pins this morning's recovery to the correct day.
  fetchedSleeps = sleeps.filter((s) => s.nap);
  await syncWhoopRange(db, user.id, "2026-11-29", "2026-11-29", "fixture-whoop");
  checkRows([["2026-11-29", 2]]);
  assert.equal((await readDay("2026-11-28"))?.recovery_score, 55);
});

test("wake dates follow the sleep offset on both sides of UTC midnight and ignore naps", () => {
  const sleep = (end: string, timezone_offset: string, nap = false) =>
    ({ end, timezone_offset, nap }) as WhoopSleep;
  assert.equal(wakeDate(sleep("2026-11-29T22:30:00Z", "+09:00")), "2026-11-30");
  assert.equal(wakeDate(sleep("2026-11-30T02:00:00Z", "-06:00")), "2026-11-29");
  assert.equal(wakeDate(sleep("2026-11-30T00:30:00+05:30", "")), "2026-11-30");
  assert.equal(wakeDate(sleep("2026-11-30T17:00:00Z", "-06:00", true)), null);
  assert.equal(wakeDate(sleep("invalid", "-06:00")), null);
});
