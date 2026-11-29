import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../../public/sw.js", import.meta.url), "utf8");
const origin = "https://tracker.example.invalid";
const cacheName = "health-tracker-static-v3";

function loadWorker({
  fetch = async () => { throw new Error("offline"); },
  cached,
}: {
  fetch?: () => Promise<Response>;
  cached?: Response;
} = {}) {
  const events = new Map<string, (event: object) => void>();
  const operations: string[] = [];
  runInNewContext(source, {
    URL,
    fetch,
    self: {
      location: { origin },
      addEventListener: (name: string, listener: (event: object) => void) => events.set(name, listener),
      clients: { claim: async () => { operations.push("claim"); } },
    },
    caches: {
      keys: async () => ["unrelated-app", "health-tracker-v1", "health-tracker-static-v2", cacheName],
      delete: async (name: string) => { operations.push(`delete:${name}`); },
      open: async (name: string) => {
        assert.equal(name, cacheName);
        return { match: async () => cached, put: async () => { operations.push("put"); } };
      },
    },
  });
  return { events, operations };
}

test("worker waits for owned cache cleanup and preserves other same-origin caches", async () => {
  const { events, operations } = loadWorker();
  const pending: Promise<unknown>[] = [];
  events.get("activate")?.({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
  assert.equal(pending.length, 1);
  await pending[0];
  assert.deepEqual(operations, ["delete:health-tracker-v1", "delete:health-tracker-static-v2", "claim"]);
});

test("worker returns a cached icon offline and handles the failed revalidation", async () => {
  const cached = new Response("cached");
  const { events } = loadWorker({ cached });
  const pending: Promise<unknown>[] = [];
  const responses: Promise<Response>[] = [];
  events.get("fetch")?.({
    request: new Request(origin + "/icon-192.png"),
    waitUntil: (promise: Promise<unknown>) => pending.push(promise),
    respondWith: (promise: Promise<Response>) => responses.push(promise),
  });
  assert.equal(pending.length, 1);
  assert.equal(responses.length, 1);
  assert.equal(await responses[0], cached);
  await pending[0];
});

test("worker leaves navigations, APIs and non-static paths on the network", () => {
  const { events } = loadWorker();
  const ignoredRequests = [
    { method: "GET", url: origin + "/", mode: "navigate" },
    new Request(origin + "/api/ai/command"),
    new Request(origin + "/account/attachment.png"),
  ];
  for (const request of ignoredRequests) {
    const unexpected = () => assert.fail(`Worker intercepted ${request.url}`);
    events.get("fetch")?.({ request, waitUntil: unexpected, respondWith: unexpected });
  }
});
