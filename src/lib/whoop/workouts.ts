import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchWorkoutById, getValidAccessToken } from "./client";
import type { WhoopWorkout } from "./types";

export function toCachedWhoopWorkout(userId: string, workout: WhoopWorkout) {
  return {
    user_id: userId,
    whoop_workout_id: workout.id.toString(),
    start_time: workout.start,
    end_time: workout.end,
    sport_id: workout.sport_id,
    strain: workout.score?.strain ?? null,
    avg_hr: workout.score?.average_heart_rate ?? null,
    max_hr: workout.score?.max_heart_rate ?? null,
    raw_data: workout,
    synced_at: new Date().toISOString(),
  };
}

export function isWhoopWorkoutId(id: unknown): id is string {
  return typeof id === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id);
}

export async function applyWhoopWorkoutEvent(
  supabase: SupabaseClient,
  userId: string,
  memberId: number,
  type: "workout.updated" | "workout.deleted",
  id: string,
): Promise<"updated" | "deleted"> {
  if (!isWhoopWorkoutId(id)) throw new Error("WHOOP workout identity is invalid");
  const token = await getValidAccessToken(userId);
  if (!token) throw new Error("WHOOP connection could not be refreshed");
  const workout = await fetchWorkoutById(token, id);
  if (workout && (workout.id !== id || workout.user_id !== memberId)) {
    throw new Error("WHOOP returned a different workout or member");
  }

  if (type === "workout.deleted") {
    if (workout) throw new Error("WHOOP has not confirmed workout deletion");
    // User-authored workout sessions and exercise logs are independent and
    // retain their links and history. Only remove the exact provider cache row.
    const { error } = await supabase.from("whoop_workouts").delete()
      .eq("user_id", userId)
      .eq("whoop_workout_id", id);
    if (error) throw new Error("Failed to remove the cached WHOOP workout");
    return "deleted";
  }

  if (!workout) throw new Error("WHOOP workout is unavailable for update");
  const { error } = await supabase.from("whoop_workouts")
    .upsert(toCachedWhoopWorkout(userId, workout), { onConflict: "user_id,whoop_workout_id" });
  if (error) throw new Error("Failed to save the cached WHOOP workout");
  return "updated";
}
