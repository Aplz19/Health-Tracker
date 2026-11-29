import type { WhoopCycle, WhoopRecovery, WhoopSleep } from "./types";

interface DailyCycle {
  cycle: WhoopCycle;
  recovery?: WhoopRecovery;
  sleep?: WhoopSleep;
}

// The daily table can hold one cycle. Prefer scored recovery, then a scored
// main sleep, then strain. Break ties consistently across WHOOP page orders.
function compareCycles(a: DailyCycle, b: DailyCycle): number {
  return (
    Number(!!a.recovery?.score) - Number(!!b.recovery?.score) ||
    Number(!!a.sleep?.score && !a.sleep.nap) - Number(!!b.sleep?.score && !b.sleep.nap) ||
    Number(!!a.cycle.score) - Number(!!b.cycle.score) ||
    Date.parse(a.cycle.start) - Date.parse(b.cycle.start) ||
    a.cycle.id - b.cycle.id ||
    Date.parse(a.cycle.updated_at) - Date.parse(b.cycle.updated_at)
  );
}

export function selectDailyCycles(
  cycles: WhoopCycle[],
  recoveries: WhoopRecovery[],
  sleeps: WhoopSleep[],
  dateOf: (cycle: WhoopCycle) => string,
): Map<string, DailyCycle> {
  const recoveryByCycle = new Map(recoveries.map((r) => [r.cycle_id, r]));
  const sleepById = new Map(sleeps.map((s) => [s.id, s]));
  const sleepByCycle = new Map<number, WhoopSleep>();
  for (const sleep of sleeps) {
    const previous = sleepByCycle.get(sleep.cycle_id);
    if (!previous || (previous.nap && !sleep.nap) ||
        (sleep.nap === previous.nap && sleep.end > previous.end)) {
      sleepByCycle.set(sleep.cycle_id, sleep);
    }
  }

  const days = new Map<string, DailyCycle>();
  for (const cycle of cycles) {
    if (!cycle.start) continue;
    const date = dateOf(cycle);
    const recovery = recoveryByCycle.get(cycle.id);
    const sleep = (recovery && sleepById.get(recovery.sleep_id)) ?? sleepByCycle.get(cycle.id);
    const candidate = { cycle, recovery, sleep };
    const previous = days.get(date);
    if (!previous || compareCycles(candidate, previous) > 0) days.set(date, candidate);
  }
  return days;
}
