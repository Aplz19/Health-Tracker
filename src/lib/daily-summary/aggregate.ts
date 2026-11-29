import { readWhoopDays } from "@/lib/whoop/stored-days";
import { getRequiredServerSupabase } from "@/lib/supabase/server";
import { readPages, requireRead } from "@/lib/supabase/read-pages";
import { aggregateNutrition } from "@/lib/analytics/nutrition";
import { sleepDetailFromRaw, userCalibratingFromRaw } from "@/lib/whoop/raw";
import {
  enabledSorted,
  interpretLog,
  resolveFromLegacy,
  resolveFromV2,
} from "@/lib/habits/logic";
import type { HabitLog, HabitPreference, UserHabitRow } from "@/types/habits";
import type {
  DailySummaryData,
  DailySummaryTotals,
  MealSummary,
  MealFoodItem,
  SupplementsSummary,
  TrackedItemSummaryEntry,
  WorkoutSummary,
  ExerciseSummary,
  TreadmillSummary,
  WhoopSummary,
  HabitSummaryEntry,
} from "./types";
import { isMissingNutritionQuality, isMissingTable } from "./source-errors";

// Format time as "8:30 AM"
function formatTime(hour: number, minute: number, isPm: boolean): string {
  const displayHour = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  const displayMinute = minute.toString().padStart(2, "0");
  const period = isPm ? "PM" : "AM";
  return `${displayHour}:${displayMinute} ${period}`;
}

async function readByIds<T>(
  ids: string[],
  source: string,
  read: (ids: string[], from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  const chunkSize = 100;
  for (let offset = 0; offset < ids.length; offset += chunkSize) {
    const chunk = ids.slice(offset, offset + chunkSize);
    rows.push(...await readPages(source, (from, to) => read(chunk, from, to)));
  }
  return rows;
}

function addNutrient(total: number | null, value: number | null): number | null {
  return total === null || value === null ? null : total + value;
}

function servingNutrient(value: number | null, servings: number): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value * servings : null;
}

// Fetch and aggregate all data for a specific date and user
export async function aggregateDailyData(date: string, userId: string): Promise<DailySummaryData> {
  const supabase = getRequiredServerSupabase();

  // Fetch only this user's rows for the selected day. Catalog lookups happen
  // in a second, ID-scoped phase so summary generation never downloads every
  // food, exercise, and set in the database.
  const [
    meals,
    foodLogs,
    trackedLogs,
    exerciseLogs,
    treadmillSessions,
    [whoopRow],
  ] = await Promise.all([
    readPages("meals", (from, to) => supabase.from("meals").select("*")
      .eq("date", date).eq("user_id", userId).order("time_hour").order("time_minute").order("id").range(from, to)),
    readPages("food logs", (from, to) => supabase.from("food_logs").select("*")
      .eq("date", date).eq("user_id", userId).order("id").range(from, to)),
    // Supplements AND medications, from the generic tracked-item tables that
    // replaced the 15 one-table-per-supplement designs.
    readPages("tracked item logs", (from, to) => supabase
      .from("tracked_item_logs")
      .select(
        "amount, doses_taken, item:user_tracked_items ( name, kind, unit, doses_per_day, legacy_key )"
      )
      .eq("date", date)
      .eq("user_id", userId).order("id").range(from, to)),
    readPages("exercise logs", (from, to) => supabase.from("exercise_logs").select("*")
      .eq("date", date).eq("user_id", userId).order("id").range(from, to)),
    readPages("treadmill sessions", (from, to) => supabase.from("treadmill_sessions").select("*")
      .eq("date", date).eq("user_id", userId).order("id").range(from, to)),
    readWhoopDays(supabase, date, date, userId),
  ]);

  const foodIds = [...new Set(foodLogs.map((log) => log.food_id))];
  const exerciseLogIds = exerciseLogs.map((log) => log.id);
  const exerciseIds = [...new Set(exerciseLogs.map((log) => log.exercise_id))];

  const [foods, exerciseSets, exercises] = await Promise.all([
    readByIds(foodIds, "food catalog", (ids, from, to) => supabase
          .from("foods")
          .select(
            "id, name, serving_size, calories, protein, total_fat, total_carbohydrates, fiber, sugar, sodium, saturated_fat, vitamin_a, vitamin_c, vitamin_d, calcium, iron"
          )
          .in("id", ids).order("id").range(from, to)),
    readByIds(exerciseLogIds, "exercise sets", (ids, from, to) => supabase
          .from("exercise_sets")
          .select("id, log_id, set_number, is_warmup, reps, weight, notes")
          .in("log_id", ids).order("id").range(from, to)),
    readByIds(exerciseIds, "exercise catalog", (ids, from, to) => supabase.from("exercises")
      .select("id, name, category").in("id", ids).order("id").range(from, to)),
  ]);

  // Create lookup maps
  const foodsMap = new Map(foods.map((f) => [f.id, f]));
  const exercisesMap = new Map(exercises.map((e) => [e.id, e]));
  const mealIds = new Set(meals.map((meal) => meal.id));
  const resolvedFoodLogs = foodLogs.map((log) => {
    const food = foodsMap.get(log.food_id);
    if (!food) throw new Error("A food log references a missing catalog food");
    if (log.meal_id != null && !mealIds.has(log.meal_id)) {
      throw new Error("A food log references a missing meal");
    }
    if (!Number.isFinite(log.servings)) throw new Error("A food log has an invalid serving count");
    return { ...log, food };
  });

  // Build meals with foods
  const mealSummaries: MealSummary[] = meals.map((meal) => {
    const mealFoodLogs = resolvedFoodLogs.filter((log) => log.meal_id === meal.id);
    const mealFoods: MealFoodItem[] = mealFoodLogs.map((log) => {
      const food = log.food;
      return {
        food_id: log.food_id,
        name: food.name,
        serving_size: food.serving_size || "",
        servings: log.servings,
        calories: servingNutrient(food.calories, log.servings),
        protein: servingNutrient(food.protein, log.servings),
        fat: servingNutrient(food.total_fat, log.servings),
        carbs: servingNutrient(food.total_carbohydrates, log.servings),
      };
    });

    const mealTotals = mealFoods.reduce<MealSummary["meal_totals"]>(
      (acc, food) => ({
        calories: addNutrient(acc.calories, food.calories),
        protein: addNutrient(acc.protein, food.protein),
        fat: addNutrient(acc.fat, food.fat),
        carbs: addNutrient(acc.carbs, food.carbs),
      }),
      mealFoods.length ? { calories: 0, protein: 0, fat: 0, carbs: 0 } :
        { calories: null, protein: null, fat: null, carbs: null }
    );

    return {
      meal_id: meal.id,
      name: meal.name,
      time: formatTime(meal.time_hour, meal.time_minute, meal.is_pm),
      time_hour: meal.time_hour,
      time_minute: meal.time_minute,
      is_pm: meal.is_pm,
      foods: mealFoods,
      meal_totals: mealTotals,
    };
  });

  // Calculate daily nutrition totals from all food logs
  const [dayNutrition] = aggregateNutrition(resolvedFoodLogs, new Set());
  const totals: DailySummaryTotals = {
    calories: dayNutrition?.calories ?? null,
    protein: dayNutrition?.protein ?? null,
    fat: dayNutrition?.fat ?? null,
    carbs: dayNutrition?.carbs ?? null,
    fiber: dayNutrition?.fiber ?? null,
    sugar: dayNutrition?.sugar ?? null,
    sodium: dayNutrition?.sodium ?? null,
    saturated_fat: dayNutrition?.saturatedFat ?? null,
    vitamin_a: dayNutrition?.vitaminA ?? null,
    vitamin_c: dayNutrition?.vitaminC ?? null,
    vitamin_d: dayNutrition?.vitaminD ?? null,
    calcium: dayNutrition?.calcium ?? null,
    iron: dayNutrition?.iron ?? null,
  };

  // Everything taken today, supplements and medications alike.
  type TrackedItemJoin = {
    name: string;
    kind: "supplement" | "medication";
    unit: string;
    doses_per_day: number;
    legacy_key: string | null;
  };

  // PostgREST types a to-one embed as an array; normalize to a single object.
  const trackedRows = (
    trackedLogs as unknown as Array<{
      amount: number;
      doses_taken: number;
      item: TrackedItemJoin | TrackedItemJoin[] | null;
    }>
  ).map((row) => {
    const item = Array.isArray(row.item) ? row.item[0] : row.item;
    if (!item) throw new Error("A tracked log references a missing item");
    return { amount: row.amount, doses_taken: row.doses_taken, item };
  });

  const tracked: TrackedItemSummaryEntry[] = trackedRows.map((row) => ({
    name: row.item.name,
    kind: row.item.kind,
    unit: row.item.unit,
    amount: row.amount,
    doses_taken: row.doses_taken,
    doses_per_day: row.item.doses_per_day,
  }));

  // Legacy fixed-key supplement block, kept populated so the ~380 summaries
  // written before the migration stay comparable with new ones. `tracked`
  // above is the complete picture (custom supplements + medications).
  const amountFor = (legacyKey: string) =>
    trackedRows.find((row) => row.item.legacy_key === legacyKey)?.amount ?? 0;

  const supplements: SupplementsSummary = {
    creatine: amountFor("creatine"),
    d3: amountFor("d3"),
    k2: amountFor("k2"),
    vitamin_c: amountFor("vitaminC"),
    zinc: amountFor("zinc"),
    magnesium: amountFor("magnesium"),
    melatonin: amountFor("melatonin"),
    caffeine: amountFor("caffeine"),
  };

  // Build exercise summaries
  const exerciseSummaries: ExerciseSummary[] = exerciseLogs.map((log) => {
    const exercise = exercisesMap.get(log.exercise_id);
    if (log.exercise_id != null && !exercise) {
      throw new Error("An exercise log references a missing exercise");
    }
    const sets = exerciseSets
      .filter((s) => s.log_id === log.id)
      .sort((a, b) => a.set_number - b.set_number)
      .map((s) => ({
        set_number: s.set_number,
        is_warmup: s.is_warmup,
        reps: s.reps,
        weight: s.weight,
        notes: s.notes,
      }));

    const totalReps = sets.reduce((sum, s) => sum + (s.reps || 0), 0);
    const maxWeight = sets.reduce((max, s) => Math.max(max, s.weight || 0), 0);

    return {
      exercise_id: log.exercise_id,
      name: exercise?.name || "Unknown",
      category: exercise?.category || "unknown",
      sets,
      total_sets: sets.length,
      total_reps: totalReps,
      max_weight: maxWeight > 0 ? maxWeight : null,
    };
  });

  // Build treadmill summaries
  const treadmillSummaries: TreadmillSummary[] = treadmillSessions.map((session) => ({
    session_id: session.id,
    duration_minutes: session.duration_minutes,
    incline: session.incline,
    speed: session.speed,
    notes: session.notes,
  }));

  const workout: WorkoutSummary = {
    exercises: exerciseSummaries,
    treadmill: treadmillSummaries,
    total_exercises: exerciseSummaries.length,
    total_sets: exerciseSummaries.reduce((sum, e) => sum + e.total_sets, 0),
    total_cardio_minutes: treadmillSummaries.reduce((sum, t) => sum + t.duration_minutes, 0),
  };

  // Build Whoop summary
  const whoop: WhoopSummary | null = whoopRow
    ? {
        recovery_score: whoopRow.recovery_score,
        hrv_rmssd: whoopRow.hrv_rmssd,
        resting_heart_rate: whoopRow.resting_heart_rate,
        spo2_percentage: whoopRow.spo2_percentage,
        skin_temp_celsius: whoopRow.skin_temp_celsius,
        sleep_score: whoopRow.sleep_score,
        sleep_duration_minutes: whoopRow.sleep_duration_minutes,
        strain_score: whoopRow.strain_score,
        kilojoules: whoopRow.kilojoules,
        avg_heart_rate: whoopRow.avg_heart_rate,
        max_heart_rate: whoopRow.max_heart_rate,
        // Already archived in raw_data by the sync; promoted here so analysis
        // reading daily_summaries can finally see it.
        ...sleepDetailFromRaw(whoopRow.raw_data),
        user_calibrating: userCalibratingFromRaw(whoopRow.raw_data),
      }
    : null;

  // Habits + day note (habits v2). Sparse truth: every ENABLED habit gets an
  // entry; value stays null when nothing was logged that day. Falls back to
  // the legacy preferences path while add_habits_v2.sql is unapplied, and
  // omits the note (table won't exist yet).
  let useLegacyHabits = false;
  const [habitLogs, userHabits, noteResult] = await Promise.all([
    readPages("habit logs", (from, to) => supabase.from("habit_logs").select("*")
      .eq("date", date).eq("user_id", userId).order("id").range(from, to)),
    readPages("habit definitions", async (from, to) => {
      const result = await supabase
      .from("user_habits")
      .select("*")
      .eq("user_id", userId)
      .order("sort_order").order("id").range(from, to);
      if (from === 0 && isMissingTable(result.error)) {
        useLegacyHabits = true;
        return { data: [], error: null };
      }
      return result;
    }),
    supabase
      .from("daily_notes")
      .select("note, nutrition_quality")
      .eq("date", date)
      .eq("user_id", userId)
      .maybeSingle(),
  ]);

  let enabledHabits;
  if (useLegacyHabits) {
    const prefs = await readPages("legacy habit preferences", (from, to) => supabase
      .from("user_habit_preferences")
      .select("*")
      .eq("user_id", userId).order("id").range(from, to));
    enabledHabits = enabledSorted(
      resolveFromLegacy((prefs as HabitPreference[]) || [])
    );
  } else {
    enabledHabits = enabledSorted(resolveFromV2(userHabits as UserHabitRow[]));
  }

  const habits: HabitSummaryEntry[] = enabledHabits.map((habit) => {
    const log = (habitLogs as HabitLog[]).find((l) => l.habit_key === habit.key);
    const interpreted = interpretLog(habit.valueKind, log);
    return {
      habit_key: habit.key,
      name: habit.name,
      kind: habit.valueKind,
      unit: habit.unit,
      goal: habit.goalAmount,
      logged: interpreted.logged,
      value: interpreted.value,
    };
  });

  let day_note: string | null = null;
  let nutrition_quality: DailySummaryData["nutrition_quality"] = null;
  if (isMissingNutritionQuality(noteResult.error)) {
    const legacyNote = await supabase
      .from("daily_notes")
      .select("note")
      .eq("date", date)
      .eq("user_id", userId)
      .maybeSingle();
    day_note = requireRead("daily note", legacyNote)?.note || null;
  } else if (!isMissingTable(noteResult.error)) {
    const note = requireRead("daily note and nutrition quality", noteResult);
    day_note = note?.note || null;
    nutrition_quality = note?.nutrition_quality ?? null;
  }

  return {
    date,
    totals,
    meals: mealSummaries,
    supplements,
    tracked,
    workout,
    whoop,
    habits,
    day_note,
    nutrition_quality,
  };
}

// Save aggregated data to daily_summaries table
export async function saveDailySummary(date: string, userId: string, data: DailySummaryData) {
  const supabase = getRequiredServerSupabase();
  const { error } = await supabase
    .from("daily_summaries")
    .upsert(
      {
        user_id: userId,
        date,
        data,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,date" }
    );

  if (error) throw error;
}

// Main function: aggregate and save for a specific user
export async function syncDailySummary(date: string, userId: string): Promise<DailySummaryData> {
  const data = await aggregateDailyData(date, userId);
  await saveDailySummary(date, userId, data);
  return data;
}
