import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteTokens, getValidAccessToken } from "./client";
import type { WhoopTokens } from "./types";

test("WHOOP refresh updates only the original version and cannot restore a disconnected row", async (t) => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.example",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    WHOOP_CLIENT_ID: "fixture-client",
    WHOOP_CLIENT_SECRET: "fixture-secret",
  });

  const userId = "fixture-user";
  const previous = (): WhoopTokens => ({
    id: "fixture-row",
    access_token: "fixture-expired-credential",
    refresh_token: "fixture-refresh-credential",
    expires_at: new Date(Date.now() - 10_000).toISOString(),
    updated_at: new Date(Date.now() - 60_000).toISOString(),
    created_at: new Date(Date.now() - 60_000).toISOString(),
    whoop_user_id: 13,
  });
  let row: WhoopTokens | null;
  let onRefresh: () => Promise<void>;
  let deleteFails = false;
  let writes = 0;
  const cases = [
    { change: async () => { await deleteTokens(userId); }, token: null },
    { change: async () => {
      row = { ...previous(), access_token: "fixture-reconnected", expires_at: new Date(Date.now() + 3600_000).toISOString() };
    }, token: "fixture-reconnected" },
    { change: async () => {}, token: "fixture-refreshed" },
  ];

  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname === "api.prod.whoop.com" && url.pathname === "/oauth/oauth2/token") {
      await onRefresh();
      return Response.json({ access_token: "fixture-refreshed", refresh_token: "fixture-next", expires_in: 3600 });
    }
    assert.equal(url.hostname, "fixture.example");
    assert.equal(url.pathname, "/rest/v1/whoop_tokens");
    assert.equal(url.searchParams.get("user_id"), "eq." + userId);
    if (request.method === "GET") return Response.json(row ? [row] : []);
    if (request.method === "DELETE") {
      if (deleteFails) {
        return Response.json({ code: "42501", message: "denied" }, { status: 403 });
      }
      row = null;
      return new Response(null, { status: 204 });
    }

    assert.equal(request.method, "PATCH");
    assert.equal(url.searchParams.has("refresh_token"), false);
    if (row && ["id", "updated_at", "expires_at"].every((column) =>
      url.searchParams.get(column) === "eq." + row?.[column as keyof WhoopTokens])) {
      row = { ...row, ...await request.json() };
      writes++;
      return Response.json({ id: row?.id });
    }
    return Response.json(null);
  });

  for (const { change, token } of cases) {
    row = previous();
    onRefresh = change;
    assert.equal(await getValidAccessToken(userId), token);
  }
  assert.equal(writes, 1);

  deleteFails = true;
  await assert.rejects(deleteTokens(userId), /Failed to remove/);
});
