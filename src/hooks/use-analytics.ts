"use client";

import { useState, useEffect, useCallback } from "react";
import { readWhoopDays } from "@/lib/whoop/stored-days";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/auth-context";
import { useAnalyticsQuery } from "@/hooks/use-analytics-query";
import { readPages } from "@/lib/supabase/read-pages";
import { aggregateNutrition, type DailyNutrition } from "@/lib/analytics/nutrition";
import { addDays } from "@/lib/daily-summary/date";
import { isMissingNutritionQuality, isMissingTable } from "@/lib/daily-summary/source-errors";
import type {
  ExerciseSet,
  TreadmillSession,
} from "@/lib/supabase/types";
import { format } from "date-fns";

export type TimeRange = "7d" | "30d" | "90d";

/**
 * Time range options for analytics UI
 */
export const TIME_RANGE_OPTIONS: { value: TimeRange; label: string }[] = [
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "90d", label: "90D" },
];

export interface DailyWhoop {
  date: string;
  recovery: number | null;
  hrv: number | null;
  rhr: number | null;
  sleepScore: number | null;
  sleepDuration: number | null;
  strain: number | null;
  spo2: number | null;
  skinTemp: number | null;
  kilojoules: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
}

export interface DailyCreatine {
  date: string;
  amount: number;
}

/** A supplement's logged amount for one day, in that supplement's own unit. */
export interface DailySupplementAmount {
  date: string;
  amount: number;
}

export interface DailyExercise {
  date: string;
  workouts: number;
  totalSets: number;
  totalVolume: number;
}

export interface DailyCardio {
  date: string;
  sessions: number;
  totalMinutes: number;
}

export interface AnalyticsData {
  /** Excludes days flagged as incompletely tracked (see excludedNutritionDates). */
  nutrition: DailyNutrition[];
  /** Days dropped from `nutrition` because the user marked them untrustworthy. */
  excludedNutritionDates: string[];
  whoop: DailyWhoop[];
  creatine: DailyCreatine[];
  /**
   * Daily amounts per supplement key (creatine, d3, k2, ...), each in that
   * supplement's own unit. Only populated for supplements requested via the
   * hook's `supplementKeys` argument.
   */
  supplements: Record<string, DailySupplementAmount[]>;
  exercise: DailyExercise[];
  cardio: DailyCardio[];
}

function getDaysForRange(range: TimeRange): number {
  switch (range) {
    case "7d": return 7;
    case "30d": return 30;
    case "90d": return 90;
  }
}

/**
 * The window every analytics view covers: the last N COMPLETE days.
 *
 * Today is deliberately excluded. Including it mixed a partial day into every
 * average, so a number watched mid-morning drifted upward all day as food was
 * logged -- the same "partial data is indistinguishable from a real low value"
 * problem the nutrition-quality flag exists for, arriving through the date
 * window instead of through the data.
 *
 * Exported so the habit dashboard uses exactly the same window as the charts.
 */
export interface AnalyticsWindow {
  days: number;
  startDate: string;
  endDate: string;
}

export function useAnalyticsWindow(range: TimeRange): AnalyticsWindow {
  const [today, setToday] = useState(() => format(new Date(), "yyyy-MM-dd"));
  useEffect(() => {
    const refreshDate = () => setToday(format(new Date(), "yyyy-MM-dd"));
    const timer = window.setInterval(refreshDate, 30_000);
    window.addEventListener("focus", refreshDate);
    document.addEventListener("visibilitychange", refreshDate);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refreshDate);
      document.removeEventListener("visibilitychange", refreshDate);
    };
  }, []);
  const days = getDaysForRange(range);
  return {
    days,
    startDate: addDays(today, -days),
    endDate: addDays(today, -1),
  };
}

const EMPTY_ANALYTICS: AnalyticsData = {
  nutrition: [],
  excludedNutritionDates: [],
  whoop: [],
  creatine: [],
  supplements: {},
  exercise: [],
  cardio: [],
};

interface AnalyticsExerciseLog {
  date: string;
  exercise_sets: Array<Pick<ExerciseSet, "reps" | "weight" | "is_warmup">> | null;
}

type AnalyticsCardioLog = Pick<TreadmillSession, "date" | "duration_minutes">;

export function useAnalytics(
  { startDate, endDate }: AnalyticsWindow,
  /**
   * Supplement metric keys to fetch (e.g. ["creatine", "d3"]). Each costs one
   * query, so callers pass only what the user has enabled — the repo's
   * "gate unused queries" convention.
   */
  supplementKeys: string[] = []
) {
  const { user } = useAuth();
  const userId = user?.id;
  const supplementCacheKey = [...supplementKeys].sort().join(",");
  const cacheKey = userId ? `analytics:${userId}:${startDate}:${endDate}:${supplementCacheKey}` : null;
  const fetchData = useCallback(async (signal: AbortSignal): Promise<AnalyticsData> => {
    if (!userId) throw new Error("Not authenticated");
    const requestedSupplements = supplementCacheKey ? supplementCacheKey.split(",") : [];
    // These datasets are independent; fetching them together cuts analytics
    // startup from five network round trips in series to one parallel round.
    const [
      foodLogs,
      whoopData,
      exerciseLogs,
      cardioLogs,
    ] = await Promise.all([
      readPages("food logs", (from, to) => supabase.from("food_logs").select(`
        date,
        servings,
        food:foods (
          calories,
          protein,
          total_carbohydrates,
          total_fat,
          saturated_fat,
          trans_fat,
          polyunsaturated_fat,
          monounsaturated_fat,
          sodium,
          fiber,
          sugar,
          added_sugar,
          vitamin_a,
          vitamin_c,
          vitamin_d,
          calcium,
          iron
        )
      `).eq("user_id", userId).gte("date", startDate).lte("date", endDate).order("id").range(from, to).abortSignal(signal)),
      readWhoopDays(supabase, startDate, endDate, userId),
      readPages("exercise logs", (from, to) => supabase
        .from("exercise_logs")
        .select(`
          id,
          date,
          exercise_sets (
            reps,
            weight,
            is_warmup
          )
        `)
        .eq("user_id", userId).gte("date", startDate).lte("date", endDate).order("id").range(from, to).abortSignal(signal)),
      readPages("treadmill sessions", (from, to) => supabase
        .from("treadmill_sessions")
        .select("date, duration_minutes")
        .eq("user_id", userId).gte("date", startDate).lte("date", endDate).order("id").range(from, to).abortSignal(signal)),
    ]);

    const whoop: DailyWhoop[] = whoopData.map((d) => ({
      date: d.date,
      recovery: d.recovery_score,
      hrv: d.hrv_rmssd,
      rhr: d.resting_heart_rate,
      sleepScore: d.sleep_score,
      sleepDuration: d.sleep_duration_minutes,
      strain: d.strain_score,
      spo2: d.spo2_percentage,
      skinTemp: d.skin_temp_celsius,
      kilojoules: d.kilojoules,
      avgHeartRate: d.avg_heart_rate,
      maxHeartRate: d.max_heart_rate,
    })) || [];

    // Supplements: one query per requested supplement table, in parallel.
    // Only the supplements whose analytics metric is enabled are fetched, so
    // this stays cheap (and is skipped entirely when none are enabled).
    // One query across every tracked item (supplements and medications),
    // replacing one query per legacy *_logs table. Grouped by the item's
    // legacy_key where it has one, so existing metric keys keep working,
    // and by name for user-created items.
    const supplements: Record<string, DailySupplementAmount[]> = {};
    if (requestedSupplements.length > 0) {
      const data = await readPages("tracked item logs", (from, to) => supabase
        .from("tracked_item_logs")
        .select("date, amount, item:user_tracked_items ( name, legacy_key )")
        .eq("user_id", userId)
        .gte("date", startDate)
        .lte("date", endDate)
        .order("date").order("id").range(from, to).abortSignal(signal));

      type ItemJoin = { name: string; legacy_key: string | null };
      const wanted = new Set(requestedSupplements);
      (data as unknown as Array<{
        date: string;
        amount: number;
        item: ItemJoin | ItemJoin[] | null;
      }> | null)?.forEach((row) => {
        // PostgREST types a to-one embed as an array.
        const item = Array.isArray(row.item) ? row.item[0] ?? null : row.item;
        if (!item) return;
        const key = item.legacy_key ?? item.name;
        if (!wanted.has(key)) return;
        (supplements[key] ??= []).push({ date: row.date, amount: row.amount });
      });

      // Guarantee a (possibly empty) series for everything requested.
      requestedSupplements.forEach((key) => {
        supplements[key] ??= [];
      });
    }

    // Kept so existing consumers of `creatine` keep working.
    const creatine: DailyCreatine[] = supplements.creatine ?? [];

    // Aggregate exercise by date
    const exerciseByDate: Record<string, DailyExercise> = {};
    (exerciseLogs as AnalyticsExerciseLog[] | null)?.forEach((log) => {
      const date = log.date;
      if (!exerciseByDate[date]) {
        exerciseByDate[date] = { date, workouts: 0, totalSets: 0, totalVolume: 0 };
      }
      exerciseByDate[date].workouts += 1;
      log.exercise_sets?.forEach((set) => {
        if (!set.is_warmup) {
          exerciseByDate[date].totalSets += 1;
          exerciseByDate[date].totalVolume += (set.reps || 0) * (set.weight || 0);
        }
      });
    });

    // Aggregate cardio by date
    const cardioByDate: Record<string, DailyCardio> = {};
    (cardioLogs as AnalyticsCardioLog[] | null)?.forEach((log) => {
      const date = log.date;
      if (!cardioByDate[date]) {
        cardioByDate[date] = { date, sessions: 0, totalMinutes: 0 };
      }
      cardioByDate[date].sessions += 1;
      cardioByDate[date].totalMinutes += log.duration_minutes || 0;
    });

    // Days the user marked as not-accurately-tracked. Their nutrition is
    // dropped from every nutrition series: a partially-logged day looks like
    // a genuine low-calorie day and would quietly drag averages and
    // correlations. Only nutrition is affected — sleep, recovery and workout
    // data for the same day are still real and stay in.
    const flaggedDays = await readPages("nutrition quality flags", async (from, to) => {
      const result = await supabase
      .from("daily_notes")
      .select("date, nutrition_quality")
      .eq("user_id", userId)
      .gte("date", startDate)
      .lte("date", endDate)
      .not("nutrition_quality", "is", null)
      .order("id").range(from, to).abortSignal(signal);
      if (isMissingTable(result.error) || isMissingNutritionQuality(result.error)) {
        return { data: [], error: null };
      }
      return result;
    });
    const excludedNutritionDates = flaggedDays.map((row) => row.date).sort();
    const excluded = new Set(excludedNutritionDates);

    const byDate = (a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date);
    return {
      nutrition: aggregateNutrition(foodLogs, excluded),
      excludedNutritionDates,
      whoop,
      creatine,
      supplements,
      exercise: Object.values(exerciseByDate).sort(byDate),
      cardio: Object.values(cardioByDate).sort(byDate),
    };
  }, [userId, startDate, endDate, supplementCacheKey]);

  const result = useAnalyticsQuery(cacheKey, fetchData);
  return { ...result, data: result.data ?? EMPTY_ANALYTICS };
}
