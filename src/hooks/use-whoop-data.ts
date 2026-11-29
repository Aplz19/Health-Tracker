"use client";

import { useState, useEffect, useCallback } from "react";
import { deleteCached, getCached, hasCached, setCached } from "@/lib/client-cache";
import type { WhoopDayData } from "@/lib/whoop/types";

export function useWhoopData(date: string) {
  const cacheKey = `whoop:${date}`;
  const [data, setData] = useState<WhoopDayData | null>(
    () => getCached<WhoopDayData | null>(cacheKey) ?? null
  );
  const [isLoading, setIsLoading] = useState(() => !hasCached(cacheKey));
  const [isSyncing, setIsSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [revision, setRevision] = useState(0);
  const refetch = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setData(getCached<WhoopDayData | null>(cacheKey) ?? null);
    setIsLoading(!hasCached(cacheKey));
    setError(null);

    async function load() {
      try {
        const response = await fetch(`/api/whoop/sync?date=${date}`, { signal: controller.signal });
        const result = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || result.error) throw new Error(result.error || "Failed to fetch Whoop data");
        setData(result.data);
        setCached(cacheKey, result.data);
      } catch (err) {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to fetch Whoop data");
        setData(null);
      } finally {
        if (!controller.signal.aborted) setIsLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [cacheKey, date, revision]);

  const sync = useCallback(async (days: number = 7) => {
    setIsSyncing(true);
    setError(null);

    try {
      const response = await fetch("/api/whoop/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });

      const result = await response.json();

      if (result.error) {
        setError(result.error);
        return false;
      }

      deleteCached("whoop:", true);
      refetch();
      return true;
    } catch {
      setError("Failed to sync Whoop data");
      return false;
    } finally {
      setIsSyncing(false);
    }
  }, [refetch]);

  return {
    data: data?.date === date ? data : null,
    isLoading,
    isSyncing,
    error,
    sync,
    refetch,
  };
}
