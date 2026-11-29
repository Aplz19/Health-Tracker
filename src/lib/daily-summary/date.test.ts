import assert from "node:assert/strict";
import { test } from "node:test";
import { dateRange, isCalendarDate, previousLocalDate } from "./date";

test("rejects invalid, impossible and noncanonical calendar dates", () => {
  for (const date of [null, "", "2024-2-29", "2025-02-29", "2024-02-30", "2024-13-01", "0000-01-01", "2024-02-29T00:00Z"]) {
    assert.equal(isCalendarDate(date), false);
  }
  assert.equal(isCalendarDate("2024-02-29"), true);
  assert.equal(isCalendarDate("0001-02-28"), true);
  assert.throws(() => dateRange("2025-02-29", "2025-03-01"), RangeError);
  assert.deepEqual(dateRange("2024-03-01", "2024-02-29"), []);
  assert.throws(() => dateRange("1990-01-01", "2030-01-01"), RangeError);
});

test("runs inclusive civil-day ranges across leap day and DST transitions", () => {
  assert.deepEqual(dateRange("2024-02-28", "2024-03-01"), ["2024-02-28", "2024-02-29", "2024-03-01"]);
  assert.deepEqual(dateRange("2026-03-07", "2026-03-09"), ["2026-03-07", "2026-03-08", "2026-03-09"]);
  assert.deepEqual(dateRange("2026-10-31", "2026-11-02"), ["2026-10-31", "2026-11-01", "2026-11-02"]);
  assert.deepEqual(dateRange("9999-12-31", "9999-12-31"), ["9999-12-31"]);
  assert.equal(previousLocalDate(new Date("2026-03-08T05:59:59Z")), "2026-03-06");
  assert.equal(previousLocalDate(new Date("2026-03-08T06:00:00Z")), "2026-03-07");
  assert.equal(previousLocalDate(new Date("2026-11-02T06:00:00Z")), "2026-11-01");
});
