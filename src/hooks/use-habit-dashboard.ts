"use client";

import { useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/auth-context";
import { useAnalyticsQuery } from "@/hooks/use-analytics-query";
import { readPages } from "@/lib/supabase/read-pages";
import type { AnalyticsWindow } from "@/hooks/use-analytics";
import { isBooleanChoice, isHabitOccurrence } from "@/lib/habits/logic";
import type { HabitLog, ResolvedHabit } from "@/types/habits";

/**
 * Counts of each tracked habit over the selected analytics window.
 *
 * Deliberately numbers only -- no series, no charts. "How many days did I eat
 * out in the last 90?" is the question this answers, and a count plus the
 * denominator answers it more honestly than a sparkline would.
 *
 * Uses the same window as every other analytics view,
 * so it never disagrees with the charts and never counts the partial current
 * day.
 */

export interface HabitDashboardEntry {
  key: string;
  name: string;
  emoji: string | null;
  builtinKey: string | null;
  unit: string;
  /**
   * Days the habit actually HAPPENED: a checkbox answered yes, a yes/no choice
   * answered Yes, a number above zero. Never inferred from absence -- an
   * unlogged day is not a no (sparse truth, as in habits v2).
   */
  count: number;
  /**
   * True when the habit has no single "did it happen" reading -- a
   * multi-option choice like green/red/life -- so `count` is days logged
   * rather than days it occurred. The UI marks these so the number is not
   * misread as an occurrence rate.
   */
  countsLoggedOnly: boolean;
  /** Days the habit was logged at all, whatever the value. */
  loggedDays: number;
  /** Complete days in the window -- the denominator for the percentage. */
  totalDays: number;
}

export function useHabitDashboard({ startDate, endDate, days }: AnalyticsWindow, habits: ResolvedHabit[]) {
  const { user } = useAuth();
  const userId = user?.id;
  const cacheKey = userId ? `habit-dashboard:${userId}:${startDate}:${endDate}` : null;

  const fetchLogs = useCallback(async (signal: AbortSignal): Promise<HabitLog[]> => {
    if (!userId) throw new Error("Not authenticated");
    return readPages("habit logs", (from, to) => supabase
        .from("habit_logs")
        .select("*")
        .eq("user_id", userId)
        .gte("date", startDate)
        .lte("date", endDate)
        .order("id").range(from, to).abortSignal(signal));
  }, [userId, startDate, endDate]);
  const { data: logs, isLoading, error, refetch } = useAnalyticsQuery(cacheKey, fetchLogs);

  const entries = useMemo<HabitDashboardEntry[]>(() => {
    const byHabit = new Map<string, HabitLog[]>();
    if (!logs) return [];
    for (const log of logs) {
      const list = byHabit.get(log.habit_key);
      if (list) list.push(log);
      else byHabit.set(log.habit_key, [log]);
    }

    return habits.map((habit) => {
      const habitLogs = byHabit.get(habit.key) ?? [];
      let count = 0;
      let loggedDays = 0;

      for (const log of habitLogs) {
        const occurred = isHabitOccurrence(habit, log);
        if (occurred === null) continue; // nothing logged that day
        loggedDays += 1;
        if (occurred) count += 1;
      }

      return {
        key: habit.key,
        name: habit.name,
        emoji: habit.emoji,
        builtinKey: habit.builtinKey,
        unit: habit.unit,
        count,
        loggedDays,
        totalDays: days,
        countsLoggedOnly:
          habit.valueKind === "choice" && !isBooleanChoice(habit),
      };
    });
  }, [logs, habits, days]);

  return { entries, isLoading, error, refetch, startDate, endDate, totalDays: days };
}
