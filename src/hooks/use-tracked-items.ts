"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "@/lib/supabase/client";
import { getCached, hasCached, setCached } from "@/lib/client-cache";
import { createScopedReadTracker } from "@/lib/scoped-read-tracker";
import { isMissingSchemaError } from "@/lib/habits/logic";
import { SUPPLEMENT_DEFINITIONS } from "@/lib/supplements/config";

// Supplements and medications, one row per user-created item plus one generic
// log table — the shape habits v2 proved. Replaces 15 hardcoded definitions
// with a table each (creatine_logs, d3_logs, ...) and the ~15 useSupplement
// hook calls the dietary tab used to make.
//
// THE INVARIANT: a log row stores the amount actually taken on that date.
// Nothing here may ever recompute a historical amount from the item's current
// settings — that is what makes the logs themselves the dose history (raising
// a D3 goal from 5000 to 10000 must not rewrite the days logged at 5000).

export type TrackedItemKind = "supplement" | "medication";
export type TrackingMode = "manual" | "goal";

export interface TrackedItem {
  id: string;
  kind: TrackedItemKind;
  name: string;
  unit: string;
  /** Amount per dose. For medications, the strength of one tablet. */
  dose_amount: number | null;
  /** Doses per day; the UI renders this many checkboxes. 0 = as needed. */
  doses_per_day: number;
  /** "Currently taking". Disabling hides an item but never deletes history. */
  is_enabled: boolean;
  tracking_mode: TrackingMode;
  goal_amount: number | null;
  sort_order: number;
  legacy_key: string | null;
}

export interface TrackedItemDayLog {
  item_id: string;
  amount: number;
  doses_taken: number;
  baseline_count: number | null;
  write_token: string;
}

export type TrackedItemInput = Omit<TrackedItem, "id" | "legacy_key">;

const LOG_FIELDS = "item_id, amount, doses_taken, baseline_count, write_token";
const MIGRATION_ERROR = "Apply sql/add_tracked_item_dose_history.sql to enable tracked-item logging.";
type LogOperation = { item_id: string; write_token: string | null } & (
  | { kind: "manual"; amount: number }
  | { kind: "count"; count: number; expected_dose: number; expected_schedule: number; remaining_amount?: number }
  | { kind: "copy"; source_date: string }
);
const ITEMS_CACHE_KEY = "tracked_items";
const definitionListeners = new Set<(items: TrackedItem[]) => void>();
let definitionRevision = 0;
let savingDefinitions = 0;

function publishDefinitions(update: (items: TrackedItem[]) => TrackedItem[]) {
  const next = update(getCached<TrackedItem[]>(ITEMS_CACHE_KEY) ?? []);
  setCached(ITEMS_CACHE_KEY, next);
  definitionListeners.forEach((listener) => listener(next));
}

export function useTrackedItems(date: string) {
  const logsCacheKey = `tracked_item_logs:${date}`;

  const [items, setItemsState] = useState<TrackedItem[]>(
    () => getCached<TrackedItem[]>(ITEMS_CACHE_KEY) ?? []
  );
  const [logs, setLogsState] = useState<Record<string, TrackedItemDayLog>>(
    () => getCached<Record<string, TrackedItemDayLog>>(logsCacheKey) ?? {}
  );
  // False until we've confirmed the tables exist, so the UI can hide itself
  // rather than offering controls whose writes can't persist.
  const [available, setAvailable] = useState(() => hasCached(ITEMS_CACHE_KEY));
  const [isLoading, setIsLoading] = useState(() => !hasCached(ITEMS_CACHE_KEY));
  const [readyDate, setReadyDate] = useState<string | null>(null);
  const [logReadError, setLogReadError] = useState<string | null>(null);
  const [reads] = useState(createScopedReadTracker);

  useEffect(() => {
    definitionListeners.add(setItemsState);
    const cached = getCached<TrackedItem[]>(ITEMS_CACHE_KEY);
    if (cached) setItemsState(cached);
    return () => { definitionListeners.delete(setItemsState); };
  }, []);

  const setLogs = useCallback(
    (updater: React.SetStateAction<Record<string, TrackedItemDayLog>>) => {
      setLogsState((prev) => {
        if (!reads.isActive(date)) return prev;
        const next = typeof updater === "function" ? updater(prev) : updater;
        setCached(logsCacheKey, next);
        return next;
      });
    },
    [date, logsCacheKey, reads]
  );

  const fetchItems = useCallback(async () => {
    const revision = definitionRevision;
    try {
      const { data, error } = await supabase
        .from("user_tracked_items")
        .select(
          "id, kind, name, unit, dose_amount, doses_per_day, is_enabled, tracking_mode, goal_amount, sort_order, legacy_key"
        )
        .order("sort_order", { ascending: true })
        .order("name", { ascending: true });

      if (error) {
        if (isMissingSchemaError(error)) setAvailable(false);
        return;
      }
      setAvailable(true);
      if (revision === definitionRevision && !savingDefinitions) {
        publishDefinitions(() => (data as TrackedItem[]) ?? []);
      }
    } catch {
      // Network failure — keep whatever is cached.
    } finally {
      setIsLoading(false);
    }
  }, []);

  const fetchLogs = useCallback(async () => {
    const currentRead = reads.startRead(date);
    if (!currentRead) return;
    setLogReadError(null);
    try {
      const { data, error } = await supabase
        .from("tracked_item_logs")
        .select(LOG_FIELDS)
        .eq("date", date);

      if (!currentRead()) return;
      if (error) {
        if (error.code === "42703" || error.code === "PGRST204") {
          setLogReadError(MIGRATION_ERROR);
          return;
        }
        if (!isMissingSchemaError(error)) throw error;
        return;
      }

      const map: Record<string, TrackedItemDayLog> = {};
      (data as TrackedItemDayLog[] | null)?.forEach((row) => {
        map[row.item_id] = row;
      });
      setLogs(map);
      setReadyDate(date);
    } catch {
      if (currentRead()) {
        setLogReadError("Could not load tracked items for this day. Try again.");
      }
    }
  }, [date, reads, setLogs]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems]);

  useEffect(() => {
    reads.activate(date);
    const cached = getCached<Record<string, TrackedItemDayLog>>(logsCacheKey);
    setReadyDate(null);
    setLogsState(cached ?? {});
    fetchLogs();
    return () => reads.activate(null);
  }, [date, logsCacheKey, fetchLogs, reads]);

  const writeLogs = useCallback(async (operations: LogOperation[]) => {
    if (readyDate !== date || !reads.isActive(date)) throw new Error("Wait for this day's log to load.");
    if (!operations.length) return;

    const { data, error } = await supabase.rpc("write_tracked_item_days", {
      p_date: date,
      p_operations: operations,
    });
    if (error) {
      if (error.code === "PGRST202" || error.code === "42883") throw new Error(MIGRATION_ERROR);
      if (error.code === "PT409") await fetchLogs();
      if (error.message.startsWith("Tracking settings changed")) await fetchItems();
      throw new Error(error.message);
    }

    const saved = data as TrackedItemDayLog[];
    setLogs((prev) => {
      const next = { ...prev };
      for (const log of saved) next[log.item_id] = log;
      return next;
    });
  }, [date, fetchItems, fetchLogs, readyDate, reads, setLogs]);

  const setDayLog = useCallback((itemId: string, amount: number) => {
    if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter an amount of zero or more.");
    return writeLogs([{ kind: "manual", item_id: itemId, amount, write_token: logs[itemId]?.write_token ?? null }]);
  }, [logs, writeLogs]);

  const setDosesTaken = useCallback(async (item: TrackedItem, dosesTaken: number, remainingAmount?: number) => {
    const current = getCached<TrackedItem[]>(ITEMS_CACHE_KEY)?.find(({ id }) => id === item.id);
    if (savingDefinitions || !current?.is_enabled || current.tracking_mode !== item.tracking_mode ||
        current.dose_amount !== item.dose_amount || current.goal_amount !== item.goal_amount ||
        current.doses_per_day !== item.doses_per_day) {
      throw new Error("Tracking settings changed. Review the current dose and try again.");
    }
    await writeLogs([{
      kind: "count",
      item_id: current.id,
      write_token: logs[current.id]?.write_token ?? null,
      count: dosesTaken,
      expected_dose: current.dose_amount ?? current.goal_amount ?? 0,
      expected_schedule: current.doses_per_day,
      remaining_amount: remainingAmount,
    }]);
  }, [logs, writeLogs]);

  const fillFromDate = useCallback((sourceDate: string, targetItems: TrackedItem[]) =>
    writeLogs(targetItems.map((item) => ({
      kind: "copy",
      item_id: item.id,
      source_date: sourceDate,
      write_token: logs[item.id]?.write_token ?? null,
    }))), [logs, writeLogs]);

  const createItem = useCallback(
    async (input: TrackedItemInput) => {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) throw new Error("Not authenticated");

      const { data, error } = await supabase
        .from("user_tracked_items")
        .insert({ ...input, user_id: user.id })
        .select()
        .single();
      if (error) throw error;

      definitionRevision++;
      publishDefinitions((prev) => [...prev, data as TrackedItem]);
      return data as TrackedItem;
    },
    []
  );

  const saveSupplementChoices = useCallback(async (changes: ReadonlyMap<string, boolean>) => {
    const choices = SUPPLEMENT_DEFINITIONS.flatMap((definition, sortOrder) => {
      if (!changes.has(definition.key)) return [];
      return [{
        legacy_key: definition.key,
        name: definition.label,
        unit: definition.unit,
        default_goal: definition.defaultGoal,
        sort_order: sortOrder,
        is_enabled: changes.get(definition.key),
      }];
    });
    if (!choices.length) return;

    savingDefinitions++;
    definitionRevision++;
    try {
      const { data, error } = await supabase.rpc("save_tracked_supplement_choices", { p_choices: choices });
      if (error?.code === "PGRST202" || error?.code === "42883") {
        throw new Error("Apply sql/add_tracked_supplement_onboarding.sql to save these choices.");
      }
      if (error) throw new Error(error.message);
      const saved = data as TrackedItem[];
      const savedIds = new Set(saved.map(({ id }) => id));
      publishDefinitions((prev) => [...prev.filter(({ id }) => !savedIds.has(id)), ...saved]);
    } finally {
      savingDefinitions--;
    }
  }, []);

  const updateItem = useCallback(
    async (itemId: string, updates: Partial<TrackedItemInput>) => {
      savingDefinitions++;
      definitionRevision++;
      try {
        const { data, error } = await supabase
          .from("user_tracked_items")
          .update({ ...updates, updated_at: new Date().toISOString() })
          .eq("id", itemId)
          .select()
          .single();
        if (error) throw error;
        publishDefinitions((prev) => prev.map((item) => item.id === itemId ? data as TrackedItem : item));
      } finally {
        savingDefinitions--;
      }
    },
    []
  );

  /**
   * Deletes the item AND its logs (cascade). Only for items logged by mistake
   * — stopping something should use is_enabled, which preserves history.
   */
  const deleteItem = useCallback(
    async (itemId: string) => {
      savingDefinitions++;
      definitionRevision++;
      try {
        const { error } = await supabase
          .from("user_tracked_items")
          .delete()
          .eq("id", itemId)
          .select("id")
          .single();
        if (error) throw error;
        publishDefinitions((prev) => prev.filter((item) => item.id !== itemId));
      } finally {
        savingDefinitions--;
      }
    },
    []
  );

  const supplements = useMemo(
    () => items.filter((i) => i.kind === "supplement"),
    [items]
  );
  const medications = useMemo(
    () => items.filter((i) => i.kind === "medication"),
    [items]
  );

  return {
    items,
    supplements,
    medications,
    logs,
    available,
    isLoading,
    logsReady: readyDate === date,
    logReadError,
    refetchLogs: fetchLogs,
    setDayLog,
    setDosesTaken,
    fillFromDate,
    saveSupplementChoices,
    createItem,
    updateItem,
    deleteItem,
    refetch: fetchItems,
  };
}
