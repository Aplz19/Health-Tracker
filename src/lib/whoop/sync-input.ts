import { addDays, isCalendarDate, localDateString } from "../daily-summary/date";

export function isWhoopTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || !timeZone || timeZone.length > 100) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

export async function parseWhoopSyncInput(request: Request, defaultDays: number) {
  const raw = await request.text();
  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { days = defaultDays, timeZone = "UTC" } = body as Record<string, unknown>;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 730 ||
      !isWhoopTimeZone(timeZone)) return null;
  return { days, timeZone };
}

export function whoopLocalDayBounds(date: string, timeZone: string) {
  if (!isCalendarDate(date) || !isWhoopTimeZone(timeZone)) {
    throw new RangeError("Expected a valid calendar date and timezone");
  }
  const dayMs = 86_400_000;
  const firstInstant = (day: string) => {
    const middle = Date.parse(day + "T00:00:00Z");
    // Civil zones are within one day of UTC even as a DST transition changes
    // the length of the local day. Find the first matching civil date twice.
    let from = middle - dayMs;
    let to = middle + dayMs;
    while (from < to) {
      const midpoint = Math.floor((from + to) / 2);
      if (localDateString(new Date(midpoint), timeZone) < day) from = midpoint + 1;
      else to = midpoint;
    }
    return new Date(from).toISOString();
  };
  return { start: firstInstant(date), end: firstInstant(addDays(date, 1)) };
}
