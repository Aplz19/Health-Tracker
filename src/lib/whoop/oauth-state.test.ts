import assert from "node:assert/strict";
import { test } from "node:test";
import { checkWhoopOAuthState, createWhoopOAuthState, whoopStateLifetimeSeconds } from "./oauth-state";
import { disconnectWhoop } from "./disconnect-client";

test("WHOOP authorization state is random, signed, session-bound and time-limited", () => {
  const secret = "local-test-secret";
  const userId = "local-app-user";
  const now = 700_000;
  const { state, cookie } = createWhoopOAuthState(userId, secret, now);
  assert.notEqual(createWhoopOAuthState(userId, secret, now).state, state);
  assert.equal(checkWhoopOAuthState(cookie, state, userId, secret, now), true);
  assert.equal(checkWhoopOAuthState(cookie, state, "another-user", secret, now), false);
  assert.equal(checkWhoopOAuthState(cookie, userId, userId, secret, now), false);
  assert.equal(checkWhoopOAuthState(undefined, state, userId, secret, now), false);
  assert.equal(checkWhoopOAuthState(cookie, state, undefined, secret, now), false);
  assert.equal(checkWhoopOAuthState(cookie, state, userId, "different-secret", now), false);
  const [payload, signature] = cookie.split(".");
  assert.equal(checkWhoopOAuthState(payload + "A." + signature, state, userId, secret, now), false);
  assert.equal(checkWhoopOAuthState(cookie, state, userId, secret, now + whoopStateLifetimeSeconds * 1000), false);
});

test("disconnect requires an explicit successful response", async () => {
  const fetchResult = (status: number, success: boolean) =>
    async () => Response.json({ success }, { status });
  await disconnectWhoop(fetchResult(200, true));
  await assert.rejects(disconnectWhoop(fetchResult(503, false)), /Try again/);
  await assert.rejects(disconnectWhoop(fetchResult(200, false)), /Try again/);
  await assert.rejects(disconnectWhoop(fetchResult(500, true)), /Try again/);
});
