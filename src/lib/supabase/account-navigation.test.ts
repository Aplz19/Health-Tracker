import assert from "node:assert/strict";
import { test } from "node:test";
import { accountChangeDestination } from "./account-navigation";

const whoopReturnUrl = "https://tracker.example.invalid/?whoop_connected=true";

test("initial session and same-account updates leave the document in place", () => {
  assert.equal(accountChangeDestination(undefined, "first", whoopReturnUrl), null);
  assert.equal(accountChangeDestination(undefined, null, whoopReturnUrl), null);
  assert.equal(accountChangeDestination("first", "first", whoopReturnUrl), null);
  assert.equal(accountChangeDestination(null, null, whoopReturnUrl), null);
});

test("account changes discard document state and preserve callback parameters for the incoming account", () => {
  assert.equal(accountChangeDestination("first", "second", whoopReturnUrl), whoopReturnUrl);
  assert.equal(accountChangeDestination(null, "first", whoopReturnUrl), whoopReturnUrl);
  assert.equal(accountChangeDestination("first", null, whoopReturnUrl), "/login");
});
