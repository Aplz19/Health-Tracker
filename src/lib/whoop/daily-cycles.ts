import type { WhoopCycle, WhoopRecovery, WhoopSleep } from "./types";

export interface DailyCycle {
  cycle: WhoopCycle;
  recovery?: WhoopRecovery;
  sleep?: WhoopSleep;
}

// The daily table can hold one cycle. Prefer scored recovery, then a scored
// main sleep, then strain. Break ties consistently across WHOOP page orders.
export function compareCycles(a: DailyCycle, b: DailyCycle): number {
  return (
    Number(!!wakeDate(a.sleep, a.cycle)) - Number(!!wakeDate(b.sleep, b.cycle)) ||
    Number(!!a.recovery?.score) - Number(!!b.recovery?.score) ||
    Number(!!a.sleep?.score && !a.sleep.nap) - Number(!!b.sleep?.score && !b.sleep.nap) ||
    Number(!!a.cycle.score) - Number(!!b.cycle.score) ||
    (Date.parse(a.sleep?.end ?? "") - Date.parse(b.sleep?.end ?? "")) ||
    Date.parse(a.cycle.start) - Date.parse(b.cycle.start) ||
    a.cycle.id - b.cycle.id ||
    Date.parse(a.cycle.updated_at) - Date.parse(b.cycle.updated_at)
  );
}

function localDay(timestamp: string | undefined, recordedOffset?: string, fallbackOffset?: string): string | null {
  if (!timestamp) return null;
  const instant = Date.parse(timestamp);
  if (!Number.isFinite(instant)) return null;
  const offset = [recordedOffset, timestamp.slice(-6), fallbackOffset].find((v) => v && /^[+-]\d{2}:\d{2}$/.test(v));
  const minutes = offset
    ? (offset[0] === "-" ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4)))
    : 0;
  return new Date(instant + minutes * 60_000).toISOString().slice(0, 10);
}

/** Last night's main sleep and its recovery belong to the day the member woke. */
export function wakeDate(sleep?: WhoopSleep | null, cycle?: WhoopCycle | null): string | null {
  return sleep && !sleep.nap ? localDay(sleep.end, sleep.timezone_offset, cycle?.timezone_offset) : null;
}

export function selectDailyCycles(
  cycles: WhoopCycle[],
  recoveries: WhoopRecovery[],
  sleeps: WhoopSleep[],
): Map<string, DailyCycle> {
  const recoveryByCycle = new Map(recoveries.map((r) => [r.cycle_id, r]));
  const sleepById = new Map(sleeps.map((s) => [s.id, s]));
  const sleepByCycle = new Map<number, WhoopSleep>();
  for (const sleep of sleepById.values()) {
    if (sleep.nap) continue;
    const previous = sleepByCycle.get(sleep.cycle_id);
    if (!previous || sleep.end > previous.end) {
      sleepByCycle.set(sleep.cycle_id, sleep);
    }
  }

  const days = new Map<string, DailyCycle>();
  for (const cycle of cycles) {
    const recovery = recoveryByCycle.get(cycle.id);
    const linkedSleep = recovery && sleepById.get(recovery.sleep_id);
    const sleep = linkedSleep && !linkedSleep.nap ? linkedSleep : sleepByCycle.get(cycle.id);
    const date = wakeDate(sleep, cycle) ?? localDay(cycle.start, cycle.timezone_offset);
    if (!date) continue;
    const candidate = { cycle, recovery, sleep };
    const previous = days.get(date);
    if (!previous || compareCycles(candidate, previous) > 0) days.set(date, candidate);
  }
  return days;
}
