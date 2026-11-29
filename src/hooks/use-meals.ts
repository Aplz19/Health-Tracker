"use client";

import { useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase/client";
import { useAuth } from "@/contexts/auth-context";
import { useScopedNutritionRows } from "./use-scoped-nutrition-rows";
import type { Meal } from "@/lib/supabase/types";

export function useMeals(date: string) {
  const { user } = useAuth();
  const userId = user?.id;
  const { rows: meals, isLoading, error, apply, fetchRows, report } =
    useScopedNutritionRows<Meal>(`meals:${userId ?? "anonymous"}:${date}`);

  const fetchMeals = useCallback(async () => {
    if (!userId) return;
    await fetchRows(async () => {
      const { data, error } = await supabase
        .from("meals")
        .select("*")
        .eq("date", date)
        .eq("user_id", userId)
        .order("sort_order", { ascending: true });

      if (error) throw error;
      return (data as Meal[]) || [];
    }, "Failed to fetch meals");
  }, [date, userId, fetchRows]);

  const addMeal = async () => {
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");

      const nextOrder = meals.length;
      const nextName = `Meal ${meals.length + 1}`;

      // Default to current time
      const now = new Date();
      let hour = now.getHours();
      const minute = now.getMinutes();
      const isPm = hour >= 12;
      if (hour > 12) hour -= 12;
      if (hour === 0) hour = 12;

      const { data, error } = await supabase
        .from("meals")
        .insert({
          user_id: userId,
          date,
          name: nextName,
          time_hour: hour,
          time_minute: minute,
          is_pm: isPm,
          sort_order: nextOrder,
        })
        .select()
        .single();

      if (error) throw error;
      const meal = data as Meal;
      if (!apply((prev) => prev.some(({ id }) => id === meal.id) ? prev : [...prev, meal]))
        await fetchMeals();
      return data as Meal;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to add meal";
      report(message);
      throw err;
    }
  };

  const updateMeal = async (
    mealId: string,
    updates: Partial<Pick<Meal, "name" | "time_hour" | "time_minute" | "is_pm">>
  ) => {
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");
      const { error } = await supabase
        .from("meals")
        .update({ ...updates, updated_at: new Date().toISOString() })
        .eq("id", mealId)
        .eq("user_id", userId)
        .eq("date", date)
        .select("id")
        .single();

      if (error) throw error;
      apply((prev) =>
        prev.map((meal) =>
          meal.id === mealId ? { ...meal, ...updates } : meal
        )
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update meal";
      report(message);
      throw err;
    }
  };

  const deleteMeal = async (mealId: string) => {
    report(null);
    try {
      if (!userId) throw new Error("Not authenticated");
      const { error } = await supabase
        .from("meals")
        .delete()
        .eq("id", mealId)
        .eq("user_id", userId)
        .eq("date", date)
        .select("id")
        .single();

      if (error) throw error;
      apply((prev) => prev.filter((meal) => meal.id !== mealId));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete meal";
      report(message);
      throw err;
    }
  };

  useEffect(() => {
    void fetchMeals();
  }, [fetchMeals]);

  return {
    meals,
    isLoading,
    error,
    addMeal,
    updateMeal,
    deleteMeal,
    refetch: fetchMeals,
  };
}
