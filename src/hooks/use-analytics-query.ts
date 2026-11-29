"use client";

import { useCallback, useEffect, useState } from "react";
import { getCached, setCached } from "@/lib/client-cache";
import { settleAnalyticsRequest } from "@/lib/analytics/query";

type Result<T> = { key: string; attempt: number } & (
  { data: T; error: false } | { data?: undefined; error: true }
);

export function useAnalyticsQuery<T>(key: string | null, load: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refetch = useCallback(() => setAttempt((previous) => previous + 1), []);

  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    void settleAnalyticsRequest(controller.signal, load(controller.signal), (data) => {
      setCached(key, data);
      setResult({ key, attempt, data, error: false });
    }, (error) => {
      console.error("Could not load analytics", error);
      setResult({ key, attempt, error: true });
    });
    return () => controller.abort();
  }, [key, attempt, load]);

  const current = result?.key === key && result.attempt === attempt ? result : null;
  const data = current?.data ?? (key ? getCached<T>(key) : undefined);
  return { data, isLoading: key !== null && !current && data === undefined, error: current?.error ?? false, refetch };
}
