"use client";

import { useState, useEffect, useCallback } from "react";
import { supabase } from "@/lib/supabase/client";
import type { ExerciseLog, ExerciseSet, Exercise } from "@/lib/supabase/types";

export interface ExerciseLogWithDetails extends ExerciseLog {
  exercise: Exercise;
  sets: ExerciseSet[];
}

// Re-export for backwards compatibility
export type ExerciseSetWithDetails = ExerciseSet;

function workoutWriteError(error: { code?: string; message: string }): Error {
  if (error.code === "PGRST202" || error.code === "42883") {
    return new Error("Workout logging needs the database migration sql/add_workout_set_operations.sql. Contact support.");
  }
  return new Error(error.message);
}

export function useExerciseLogs(date: string) {
  const [logs, setLogs] = useState<ExerciseLogWithDetails[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("exercise_logs")
        .select(`
          *,
          exercise:exercises (*),
          sets:exercise_sets (*)
        `)
        .eq("date", date)
        .eq("user_id", user.id)
        .order("created_at", { ascending: true });

      if (error) throw error;

      // Sort sets by set_number within each log
      const logsWithSortedSets = (data || []).map((log: ExerciseLogWithDetails) => ({
        ...log,
        sets: (log.sets || []).sort((a: ExerciseSet, b: ExerciseSet) => a.set_number - b.set_number),
      }));

      setLogs(logsWithSortedSets as ExerciseLogWithDetails[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch exercise logs");
    } finally {
      setIsLoading(false);
    }
  }, [date]);

  // Add a new exercise log (creates the log + first set)
  const addLog = async (exerciseId: string, sessionId?: string) => {
    setError(null);
    try {
      const { data, error } = await supabase.rpc("create_workout_exercise", {
        p_date: date,
        p_exercise_id: exerciseId,
        p_session_id: sessionId ?? null,
      });
      if (error) throw workoutWriteError(error);
      const newLog = data as ExerciseLogWithDetails;

      setLogs((prev) => [...prev, newLog]);
      return newLog;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to add exercise log";
      setError(message);
      throw err;
    }
  };

  // Delete an exercise log
  const deleteLog = async (logId: string) => {
    setError(null);
    try {
      const { error } = await supabase
        .from("exercise_logs")
        .delete()
        .eq("id", logId);

      if (error) throw error;
      setLogs((prev) => prev.filter((log) => log.id !== logId));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete exercise log";
      setError(message);
      throw err;
    }
  };

  // Add a new set to an exercise log
  const addSet = async (logId: string) => {
    setError(null);
    try {
      const { data, error } = await supabase
        .rpc("append_workout_set", { p_log_id: logId })
        .single();

      if (error) throw workoutWriteError(error);

      setLogs((prev) =>
        prev.map((l) =>
          l.id === logId
            ? { ...l, sets: [...l.sets, data as ExerciseSetWithDetails].sort((a, b) => a.set_number - b.set_number) }
            : l
        )
      );
      return data;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to add set";
      setError(message);
      throw err;
    }
  };

  // Update a set
  const updateSet = async (
    setId: string,
    updates: Partial<Pick<ExerciseSet, "is_warmup" | "reps" | "weight" | "notes">>
  ) => {
    setError(null);
    try {
      const { error } = await supabase
        .from("exercise_sets")
        .update(updates)
        .eq("id", setId);

      if (error) throw error;

      setLogs((prev) =>
        prev.map((log) => ({
          ...log,
          sets: log.sets.map((set) =>
            set.id === setId ? { ...set, ...updates } : set
          ),
        }))
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to update set";
      setError(message);
      throw err;
    }
  };

  // Delete a set
  const deleteSet = async (logId: string, setId: string) => {
    setError(null);
    try {
      const { data: logDeleted, error } = await supabase.rpc("remove_workout_set", {
        p_log_id: logId,
        p_set_id: setId,
      });
      if (error) throw workoutWriteError(error);

      setLogs((prev) =>
        logDeleted
          ? prev.filter((log) => log.id !== logId)
          : prev.map((log) => log.id === logId
            ? { ...log, sets: log.sets.filter((set) => set.id !== setId) }
            : log)
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to delete set";
      setError(message);
      throw err;
    }
  };

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  return {
    logs,
    isLoading,
    error,
    addLog,
    deleteLog,
    addSet,
    updateSet,
    deleteSet,
    refetch: fetchLogs,
  };
}
