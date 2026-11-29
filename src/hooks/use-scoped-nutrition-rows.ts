"use client";

import { useCallback, useLayoutEffect, useState } from "react";
import { getCached, setCached } from "@/lib/client-cache";
import { createScopedReadTracker } from "@/lib/scoped-read-tracker";

export function useScopedNutritionRows<T>(key: string) {
  const [, notify] = useState(0);
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [tracker] = useState(createScopedReadTracker);

  useLayoutEffect(() => {
    tracker.activate(key);
    return () => tracker.activate(null);
  }, [key, tracker]);

  const report = useCallback((message: string | null) => {
    if (tracker.isActive(key)) setFailure(message === null ? null : { key, message });
  }, [key, tracker]);

  const fetchRows = useCallback(async (read: () => Promise<T[]>, fallback: string) => {
    const current = tracker.startRead(key);
    if (!current) return;
    if (getCached<T[]>(key) === undefined) setPendingKey(key);
    report(null);
    try {
      const rows = await read();
      if (!current()) return;
      setCached(key, rows);
      notify((version) => version + 1);
    } catch (error) {
      if (current()) report(error instanceof Error ? error.message : fallback);
    } finally {
      if (current()) setPendingKey(null);
    }
  }, [key, report, tracker]);

  const apply = (update: (rows: T[]) => T[]) => {
    const previous = getCached<T[]>(key);
    if (previous === undefined) return false;
    setCached(key, update(previous));
    if (tracker.afterMutation(key)) {
      notify((version) => version + 1);
      setPendingKey(null);
    }
    return true;
  };

  const rows = getCached<T[]>(key);
  return {
    rows: rows ?? [],
    isLoading: pendingKey === key || (rows === undefined && failure?.key !== key),
    error: failure?.key === key ? failure.message : null,
    fetchRows,
    report,
    apply,
  };
}
