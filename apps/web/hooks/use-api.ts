"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface UseApiOptions {
  /** Auto-refresh interval in milliseconds. 0 disables polling. */
  refreshIntervalMs?: number;
  /** When false, stop fetching and polling but keep the last data. */
  enabled?: boolean;
}

export function useApi<T>(url: string | null, options: UseApiOptions = {}) {
  const { refreshIntervalMs = 0, enabled = true } = options;

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(url && enabled));
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null);
  const [tick, setTick] = useState(0);
  const dataRef = useRef<T | null>(null);

  const refresh = useCallback(() => {
    setTick((current) => current + 1);
  }, []);

  useEffect(() => {
    if (!url) {
      setData(null);
      dataRef.current = null;
      setError(null);
      setLoading(false);
      setRefreshing(false);
      setLastUpdatedAt(null);
      return;
    }
    if (!enabled) {
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const controller = new AbortController();
    // Background polls keep the current table visible and only show a live
    // indicator; the skeleton is reserved for the first load of a filter.
    if (dataRef.current !== null) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    fetch(url, {
      cache: "no-store",
      headers: { Accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401) {
          window.location.assign("/login");
          throw new Error("登录状态已过期");
        }
        if (!response.ok) {
          const payload = (await response
            .json()
            .catch(() => null)) as { error?: string } | null;
          throw new Error(
            payload?.error ?? `请求失败（HTTP ${response.status}）`,
          );
        }
        return (await response.json()) as T;
      })
      .then((value) => {
        if (controller.signal.aborted) return;
        dataRef.current = value;
        setData(value);
        setLastUpdatedAt(new Date());
      })
      .catch((requestError: unknown) => {
        if (controller.signal.aborted) return;
        if (
          requestError instanceof DOMException &&
          requestError.name === "AbortError"
        ) {
          return;
        }
        setError(
          requestError instanceof Error
            ? requestError.message
            : "网络请求失败",
        );
      })
      .finally(() => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setRefreshing(false);
      });

    return () => controller.abort();
  }, [url, tick, enabled]);

  useEffect(() => {
    if (!url || !enabled || refreshIntervalMs <= 0) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, refreshIntervalMs);

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [url, enabled, refreshIntervalMs, refresh]);

  return {
    data,
    error,
    loading,
    refreshing,
    lastUpdatedAt,
    refresh,
  };
}
