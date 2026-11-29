import assert from "node:assert/strict";
import { test } from "node:test";
import { createScopedReadTracker } from "./scoped-read-tracker";

test("date and account changes reject late results from the previous scope", async () => {
  const tracker = createScopedReadTracker();
  const firstDay = "person-a:2026-11-28";
  const secondDay = "person-a:2026-11-29";
  const anotherAccount = "person-b:2026-11-28";
  tracker.activate(firstDay);
  const oldFirstDayRead = tracker.startRead(firstDay)!;
  const delayedRead = Promise.resolve().then(oldFirstDayRead);

  tracker.activate(secondDay);
  const secondDayRead = tracker.startRead(secondDay)!;
  assert.equal(tracker.afterMutation(firstDay), false);
  assert.equal(secondDayRead(), true);

  tracker.activate(firstDay);
  const newFirstDayRead = tracker.startRead(firstDay)!;
  assert.equal(await delayedRead, false);
  assert.equal(newFirstDayRead(), true);
  assert.equal(tracker.afterMutation(firstDay), true);
  assert.equal(newFirstDayRead(), false);

  tracker.activate(anotherAccount);
  assert.equal(tracker.startRead(firstDay), null);
  assert.equal(tracker.isActive(firstDay), false);
  assert.equal(tracker.startRead(anotherAccount)?.(), true);
});

test("a delayed tracked-dose conflict cannot restart reads for a previous day", async () => {
  const tracker = createScopedReadTracker();
  const dayA = "2026-11-28";
  const dayB = "2026-11-29";
  tracker.activate(dayA);
  let rejectWrite!: (error: { code: string }) => void;
  let staleRetryStarted = false;
  const write = new Promise<void>((_, reject) => { rejectWrite = reject; });
  const handleConflict = write.catch((error: { code: string }) => {
    if (error.code === "PT409") {
      // This is the same guarded entry used by fetchLogs for conflict refresh.
      staleRetryStarted = tracker.startRead(dayA) !== null;
    }
  });

  tracker.activate(null);
  tracker.activate(dayB);
  const finishDayB = tracker.startRead(dayB)!;
  rejectWrite({ code: "PT409" });
  await handleConflict;

  assert.equal(staleRetryStarted, false);
  assert.equal(finishDayB(), true);
});
