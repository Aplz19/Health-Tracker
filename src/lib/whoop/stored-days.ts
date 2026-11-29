import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays } from "../daily-summary/date";
import { compareCycles, wakeDate } from "./daily-cycles";
import { readWhoopRaw } from "./raw";
import type { WhoopDayData } from "./types";

// Older writers keyed rows by either the UTC or local cycle start. Look up
// both the stored key and the possible UTC wake instants for this local range.
export async function loadStoredRows(db: SupabaseClient, start: string, end: string, userId?: string) {
  const first = start === "0001-01-01" ? start : addDays(start, -1);
  const wake = "raw_data->sleep->>end";
  const after = end < "9999-12-30" ? addDays(end, 2) : null;
  // The usual exclusive upper bound needs a representable ISO date. At the
  // civil-calendar limit use the last date, with a text bound covering times
  // on that date for the JSON wake timestamp.
  const beforeDate = after ? `date.lt.${after}` : "date.lte.9999-12-31";
  const beforeWake = after ? `${wake}.lt.${after}` : `${wake}.lt.9999-12-31Z`;
  let query = db.from("whoop_data").select("*").or(
    `and(date.gte.${first},${beforeDate}),and(${wake}.gte.${first},${beforeWake})`
  );
  // Browser callers use the session and RLS. Privileged callers pass the user.
  if (userId !== undefined) query = query.eq("user_id", userId);
  query = query.order("date").order("id");
  const rows: WhoopDayData[] = [];
  for (let offset = 0; ; offset += 200) {
    const { data, error } = await query.range(offset, offset + 199);
    if (error) throw error;
    rows.push(...(data ?? []) as WhoopDayData[]);
    if (!data || data.length < 200) return rows;
  }
}

function preferRow(a: WhoopDayData, b: WhoopDayData): boolean {
  const ar = readWhoopRaw(a.raw_data);
  const br = readWhoopRaw(b.raw_data);
  if (ar.cycle && br.cycle) {
    const rank = compareCycles(
      { cycle: ar.cycle, recovery: ar.recovery ?? undefined, sleep: ar.sleep ?? undefined },
      { cycle: br.cycle, recovery: br.recovery ?? undefined, sleep: br.sleep ?? undefined }
    );
    if (rank) return rank > 0;
  }
  return a.updated_at > b.updated_at;
}

export function storedDays(rows: WhoopDayData[], start: string, end: string): WhoopDayData[] {
  const byDate = new Map<string, WhoopDayData>();
  const byCycle = new Map<number, WhoopDayData>();
  const unlinked: WhoopDayData[] = [];
  // Prefer a copy with a known wake time. Among equally dated copies, a
  // later sync may contain a WHOOP correction to the sleep or its score.
  for (const row of rows) {
    if (row.cycle_id == null) {
      unlinked.push(row);
      continue;
    }
    const prior = byCycle.get(row.cycle_id);
    const raw = readWhoopRaw(row.raw_data);
    const priorRaw = readWhoopRaw(prior?.raw_data);
    const known = !!wakeDate(raw.sleep, raw.cycle);
    const priorKnown = !!wakeDate(priorRaw.sleep, priorRaw.cycle);
    if (!prior || (known && !priorKnown) || (known === priorKnown && row.updated_at > prior.updated_at)) {
      byCycle.set(row.cycle_id, row);
    }
  }
  for (const row of [...byCycle.values(), ...unlinked]) {
    const raw = readWhoopRaw(row.raw_data);
    const date = wakeDate(raw.sleep, raw.cycle) ?? row.date;
    if (date < start || date > end) continue;
    const previous = byDate.get(date);
    if (!previous || preferRow(row, previous)) byDate.set(date, { ...row, date });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export async function readWhoopDays(db: SupabaseClient, start: string, end: string, userId?: string) {
  return storedDays(await loadStoredRows(db, start, end, userId), start, end);
}
