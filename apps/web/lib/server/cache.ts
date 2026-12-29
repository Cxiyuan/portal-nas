interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const MAX_ENTRIES = 200;
const entries = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();

export const QUERY_CACHE_TTL_MS = Math.max(
  0,
  Number(process.env.QUERY_CACHE_TTL_MS ?? "8000") || 0,
);

/**
 * Small single-flight TTL cache for read-only dashboard queries. Multiple
 * browser tabs polling the same filter within the TTL share one ClickHouse
 * query instead of multiplying the memory cost.
 */
export async function cached<T>(
  key: string,
  ttlMs: number,
  load: () => Promise<T>,
): Promise<T> {
  if (ttlMs <= 0) return load();

  const now = Date.now();
  const hit = entries.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value as T;
  }

  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;

  const promise = load()
    .then((value) => {
      if (entries.size >= MAX_ENTRIES) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(key, { expiresAt: Date.now() + ttlMs, value });
      return value;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}
