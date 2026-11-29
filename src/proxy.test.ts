import assert from "node:assert/strict";
import { test } from "node:test";
import { createServerClient } from "@supabase/ssr";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

const APP_URL = "http://localhost";
const MOCK_SUPABASE_URL = "https://proxy-test.example.invalid";

test("public assets and independently authenticated routes skip the session gate", async () => {
  for (const path of ["/sw.js", "/manifest.json", "/login", "/signup", "/api/whoop/webhook",
    "/api/cron/daily-sync", "/api/cron/whoop-sync", "/api/admin/restaurant-import", "/api/admin/food-embeddings"]) {
    const response = await proxy(new NextRequest(APP_URL + path));
    assert.equal(response.headers.get("x-middleware-next"), "1", path);
  }
});

test("signed-out pages redirect and private JSON routes respond with 401", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Signed-out requests must not contact the auth provider");
  });
  await withMockSupabase(async () => {
    const page = await proxy(new NextRequest(APP_URL));
    assert.equal(page.headers.get("location"), APP_URL + "/login");

    const api = await proxy(new NextRequest(APP_URL + "/api/ai/command"));
    assert.equal(api.status, 401);
    assert.deepEqual(await api.json(), { error: "Unauthorized" });
  });
});

test("a verified refresh sends rotated cookies both downstream and back to the browser", async (t) => {
  const user = { id: "synthetic-user", aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: "2026-01-01" };
  const authOperations: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    assert.equal(url.origin, MOCK_SUPABASE_URL);
    const operation = url.searchParams.get("grant_type") ?? url.pathname;
    authOperations.push(operation);
    if (operation === "/auth/v1/user") return Response.json(user);
    assert.ok(operation === "password" || operation === "refresh_token");
    return Response.json({
      access_token: operation + "-access",
      refresh_token: operation + "-refresh",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + (operation === "password" ? -1 : 3600),
      user,
    });
  });

  await withMockSupabase(async () => {
    const cookieJar = new Map<string, string>();
    const fakeLogin = createServerClient(MOCK_SUPABASE_URL, "local-test-key", {
      cookies: {
        getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
        setAll: (cookies) => {
          for (const { name, value } of cookies) cookieJar.set(name, value);
        },
      },
    });
    const { error } = await fakeLogin.auth.signInWithPassword({ email: "test@example.invalid", password: "local-test-password" });
    assert.equal(error, null);
    const [cookie] = [...cookieJar];
    assert.ok(cookie);
    const [name, staleValue] = cookie;
    const request = new NextRequest(APP_URL + "/api/ai/command", { headers: { cookie: `${name}=${staleValue}` } });

    const response = await proxy(request);
    const updatedCookie = response.cookies.get(name);
    assert.ok(updatedCookie);
    assert.notEqual(updatedCookie.value, staleValue);
    assert.equal(response.headers.get("x-middleware-request-cookie"), `${name}=${updatedCookie.value}`);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.equal(authOperations[0], "password");
    assert.deepEqual(authOperations.slice(-2), ["refresh_token", "/auth/v1/user"]);
  });
});

async function withMockSupabase(run: () => Promise<void>) {
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = MOCK_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "local-test-key";
  try {
    await run();
  } finally {
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = originalKey;
  }
}
