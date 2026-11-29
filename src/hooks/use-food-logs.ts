"use client";

import { useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/auth-context";
import { useScopedNutritionRows } from "./use-scoped-nutrition-rows";
import type { Food, FoodLog } from "@/lib/supabase/types";
import { FOOD_CLIENT_COLUMNS, normalizeFood } from "@/lib/food/client-food";

export interface FoodLogWithFood extends FoodLog {
  food: Food;
}

export function useFoodLogs(date: string) {
  const { user } = useAuth();
  const userId = user?.id;
  const { rows: logs, isLoading, error, apply, fetchRows, report } =
    useScopedNutritionRows<FoodLogWithFood>(`food_logs:${userId ?? "anonymous"}:${date}`);

  const fetchLogs = useCallback(async () => {
    if (!userId) return;
    await fetchRows(async () => {
      const { data, error } = await supabase
        .from("food_logs")
        .select(`
          *,
          food:foods (${FOOD_CLIENT_COLUMNS})
        `)
        .eq("date", date)
        .eq("user_id", userId)
        .order("created_at", { ascending: true });

      if (error) throw error;
      const rows = (data || []) as unknown as Array<FoodLog & {
        food: Parameters<typeof normalizeFood>[0];
      }>;
      return rows.map((row) => ({ ...row, food: normalizeFood(row.food) }));
    }, "Failed to fetch food logs");
  }, [date, userId, fetchRows]);

  const addLogs = async (mealId: string, items: ReadonlyArray<{ foodId: string; servings: number }>) => {
    if (items.length === 0) return;
    if (items.some(({ servings }) => !Number.isFinite(servings) || servings <= 0)) {
      throw new Error("Servings must be a positive number");
    }
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("food_logs")
        .insert(items.map(({ foodId, servings }) => ({
          user_id: userId,
          food_id: foodId,
          date,
          meal_id: mealId,
          servings,
        })))
        .select(`
          *,
          food:foods (${FOOD_CLIENT_COLUMNS})
        `);

      if (error) throw error;
      const rows = data as unknown as Array<FoodLog & {
        food: Parameters<typeof normalizeFood>[0];
      }>;
      const normalized = rows.map((row) => ({ ...row, food: normalizeFood(row.food) }));
      if (!apply((prev) => {
        const currentIds = new Set(prev.map(({ id }) => id));
        return [...prev, ...normalized.filter(({ id }) => !currentIds.has(id))];
      })) await fetchLogs();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to add food log";
      report(message);
      throw err;
    }
  };

  const addLog = (foodId: string, mealId: string, servings: number) =>
    addLogs(mealId, [{ foodId, servings }]);

  const updateLog = async (logId: string, servings: number) => {
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");
      const { error } = await supabase
        .from("food_logs")
        .update({ servings })
        .eq("id", logId)
        .eq("user_id", userId)
        .eq("date", date)
        .select("id")
        .single();

      if (error) throw error;
      if (!apply((prev) => prev.map((log) => log.id === logId ? { ...log, servings } : log)))
        await fetchLogs();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update food log";
      report(message);
      throw err;
    }
  };

  const deleteLog = async (logId: string) => {
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");
      const { error } = await supabase
        .from("food_logs")
        .delete()
        .eq("id", logId)
        .eq("user_id", userId)
        .eq("date", date)
        .select("id")
        .single();

      if (error) throw error;
      if (!apply((prev) => prev.filter((log) => log.id !== logId))) await fetchLogs();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete food log";
      report(message);
      throw err;
    }
  };

  // Get logs filtered by meal id
  const getLogsByMealId = (mealId: string) => {
    return logs.filter((log) => log.meal_id === mealId);
  };

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  return {
    logs,
    isLoading,
    error,
    addLog,
    addLogs,
    updateLog,
    deleteLog,
    getLogsByMealId,
    refetch: fetchLogs,
  };
}
