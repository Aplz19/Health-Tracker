/**
 * Shared Whoop -> whoop_data sync.
 *
 * The manual route, cron, webhook and backfill share this writer.
 *
 * Two bugs this exists to fix:
 *
 * 1. NULL CLOBBERING. The previous implementation built each row as
 *    `recovery?.score?.recovery_score ?? null` and upserted the whole row.
 *    Whoop scores a recovery *after* the cycle exists, so a sync that ran
 *    before scoring wrote null -- and every later re-sync wrote null again,
 *    because a cycle can come back from the API without its recovery when the
 *    two endpoints disagree at the window edge. Existing good values were
 *    overwritten. Fields are now merged: a value already in the database is
 *    never replaced by null.
 *
 * 2. TOO NARROW A WINDOW. Syncing only the last 2 days meant a recovery scored
 *    late had a very small chance of ever being picked up.
 *
 * Evidence: the 365 rows bulk-imported on 2026-01-18 are 99% complete for
 * recovery, while the 216 rows written by the daily cron are 73% -- and far
 * worse in recent months.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchCycles, fetchRecoveries, fetchSleep, getValidAccessToken } from "./client";
import { selectDailyCycles, wakeDate } from "./daily-cycles";
import { readWhoopRaw } from "./raw";
import { loadStoredRows } from "./stored-days";
import { addDays } from "../daily-summary/date";
import type { WhoopDayData } from "./types";

/** Late-scored recoveries need a wide enough window to ever be collected. */
export const DEFAULT_SYNC_LOOKBACK_DAYS = 7;

function msToMinutes(ms: number): number {
  return Math.round(ms / 60000);
}

/** Keep an existing value rather than overwriting it with null. */
function coalesce<T>(next: T | null | undefined, prev: T | null | undefined): T | null {
  return next ?? prev ?? null;
}

export interface WhoopSyncResult {
  days: number;
  withRecovery: number;
  withSleep: number;
  /** Fields kept from the database because this fetch returned nothing. */
  preserved: number;
}

export async function syncWhoopRange(
  supabase: SupabaseClient,
  userId: string,
  startStr: string,
  endStr: string,
  // Pass a token in when the caller already holds one. Each independent call to
  // getValidAccessToken can trigger its own refresh, and WHOOP's refresh tokens
  // are single-use -- so two of them racing used to end with a disconnected
  // account. Sharing one token per run removes that race.
  token?: string
): Promise<WhoopSyncResult> {
  const accessToken = token ?? (await getValidAccessToken(userId));
  if (!accessToken) throw new Error("No valid access token");

  // WHOOP filters API collections by timestamp. Include overnight sleep and
  // events on either side of UTC midnight, then filter by the member's day.
  const fromUTC = addDays(startStr, -2);
  const utcToday = new Date().toISOString().slice(0, 10);
  const paddedEnd = addDays(endStr, 1);
  const toUTC = paddedEnd < utcToday ? paddedEnd : utcToday;
  const [cycles, recoveries, sleeps] = await Promise.all([
    fetchCycles(accessToken, fromUTC, toUTC),
    fetchRecoveries(accessToken, fromUTC, toUTC),
    fetchSleep(accessToken, fromUTC, toUTC),
  ]);

  if (!cycles.length) return { days: 0, withRecovery: 0, withSleep: 0, preserved: 0 };

  const stored = await loadStoredRows(supabase, startStr, endStr, userId);
  const existingByCycle = new Map<number, WhoopDayData>();
  const storedByDate = new Map(stored.map((row) => [row.date, row]));
  // Follow only occupied destinations. A historical chain of shifted rows
  // can extend beyond the one-day margin read by loadStoredRows.
  const destinations = new Set(stored.filter((r) => r.date >= startStr && r.date <= endStr).map((r) => r.date));
  const firstLoaded = addDays(startStr, -1);
  const lastLoaded = addDays(endStr, 1);
  for (const date of destinations) {
    if (!storedByDate.has(date) && (date < firstLoaded || date > lastLoaded)) {
      const { data, error } = await supabase.from("whoop_data").select("*")
        .eq("user_id", userId).eq("date", date).maybeSingle();
      if (error) throw error;
      if (data) storedByDate.set(date, data as WhoopDayData);
    }
    const raw = readWhoopRaw(storedByDate.get(date)?.raw_data);
    const actual = wakeDate(raw.sleep, raw.cycle);
    if (actual) destinations.add(actual);
  }
  const archived = [...storedByDate.values()].sort((a, b) => a.updated_at.localeCompare(b.updated_at))
    .map((row) => {
      if (row.cycle_id != null) existingByCycle.set(row.cycle_id, row);
      return readWhoopRaw(row.raw_data);
    });
  const cyclesById = new Map(archived.flatMap(({ cycle }) => cycle ? [[cycle.id, cycle] as const] : []));
  for (const cycle of cycles) cyclesById.set(cycle.id, cycle);
  const daysByDate = selectDailyCycles(
    [...cyclesById.values()],
    [...archived.flatMap((raw) => raw.recovery ? [raw.recovery] : []), ...recoveries],
    [...archived.flatMap((raw) => raw.sleep ? [raw.sleep] : []), ...sleeps],
  );

  const freshIds = new Set(cycles.map((c) => c.id));
  const dates = new Set([...daysByDate].filter(([date, day]) =>
    date >= startStr && date <= endStr && freshIds.has(day.cycle.id)
  ).map(([date]) => date));
  // If writing a date displaces a legacy row that belongs to another day,
  // include that day in the same database statement, even at a range edge.
  for (const date of dates) {
    const occupant = storedByDate.get(date);
    const raw = readWhoopRaw(occupant?.raw_data);
    const actual = wakeDate(raw.sleep, raw.cycle);
    if (actual && daysByDate.has(actual)) dates.add(actual);
  }

  let withRecovery = 0;
  let withSleep = 0;
  let preserved = 0;
  const rows = [];

  for (const [date, { cycle, recovery, sleep }] of daysByDate) {
    if (!dates.has(date)) continue;
    const existing: Partial<WhoopDayData> = existingByCycle.get(cycle.id) ?? {};
    const savedSleep = readWhoopRaw(existing.raw_data).sleep;
    const sameSleep = !savedSleep?.nap && (!sleep || !existing.sleep_id || existing.sleep_id === sleep.id);

    let sleepDurationMinutes: number | null = null;
    let sleepScore: number | null = null;
    if (sleep?.score) {
      const stages = sleep.score.stage_summary;
      sleepDurationMinutes = msToMinutes(
        (stages?.total_light_sleep_time_milli || 0) +
          (stages?.total_slow_wave_sleep_time_milli || 0) +
          (stages?.total_rem_sleep_time_milli || 0)
      );
      sleepScore = Math.round(sleep.score.sleep_performance_percentage || 0);
    }

    const merged = {
      user_id: userId,
      date,
      cycle_id: cycle.id,
      recovery_score: coalesce(recovery?.score?.recovery_score, existing.recovery_score),
      hrv_rmssd: coalesce(recovery?.score?.hrv_rmssd_milli, existing.hrv_rmssd),
      resting_heart_rate: coalesce(recovery?.score?.resting_heart_rate, existing.resting_heart_rate),
      spo2_percentage: coalesce(recovery?.score?.spo2_percentage, existing.spo2_percentage),
      skin_temp_celsius: coalesce(recovery?.score?.skin_temp_celsius, existing.skin_temp_celsius),
      sleep_id: coalesce(sleep?.id, sameSleep ? existing.sleep_id : null),
      sleep_score: coalesce(sleepScore, sameSleep ? existing.sleep_score : null),
      sleep_duration_minutes: coalesce(sleepDurationMinutes, sameSleep ? existing.sleep_duration_minutes : null),
      strain_score: coalesce(cycle.score?.strain, existing.strain_score),
      kilojoules: coalesce(cycle.score?.kilojoule, existing.kilojoules),
      avg_heart_rate: coalesce(cycle.score?.average_heart_rate, existing.avg_heart_rate),
      max_heart_rate: coalesce(cycle.score?.max_heart_rate, existing.max_heart_rate),
      raw_data: {
        cycle,
        recovery: recovery ?? (existing.raw_data as { recovery?: unknown })?.recovery ?? null,
        sleep: sleep ?? (sameSleep ? savedSleep : null) ?? null,
      },
      updated_at: new Date().toISOString(),
    };

    if (merged.recovery_score !== null) withRecovery++;
    if (merged.sleep_score !== null) withSleep++;
    if (!recovery && existing.recovery_score != null) preserved++;

    rows.push(merged);
  }

  if (rows.length) {
    const { error } = await supabase
      .from("whoop_data")
      .upsert(rows, { onConflict: "user_id,date" });
    if (error) throw new Error(`Database error: ${error.message}`);
  }

  return { days: rows.length, withRecovery, withSleep, preserved };
}
