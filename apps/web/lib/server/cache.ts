interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const MAX_ENTRIES = 200;
const entries = new Map<string, CacheEntry<unknown>>();
const inflight = new Map<string, Promise<unknown>>();
// Bumped when a key is invalidated while a load is in flight, so the old
// result cannot be written back into the cache after the mutation committed.
const versions = new Map<string, number>();

function versionOf(key: string): number {
  return versions.get(key) ?? 0;
}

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

  const version = versionOf(key);
  const promise = load()
    .then((value) => {
      if (versionOf(key) === version) {
        if (entries.size >= MAX_ENTRIES) {
          const oldest = entries.keys().next().value;
          if (oldest !== undefined) entries.delete(oldest);
        }
        entries.set(key, { expiresAt: Date.now() + ttlMs, value });
      }
      return value;
    })
    .finally(() => {
      // After invalidation a newer request may own the in-flight slot.
      if (inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });

  inflight.set(key, promise);
  return promise;
}

/**
 * Drop every cached and in-flight entry whose key starts with `prefix`.
 * Used after a mutation so the next poll cannot serve pre-mutation data.
 */
export function invalidateCachePrefix(prefix: string): number {
  let removed = 0;

  for (const key of Array.from(entries.keys())) {
    if (key.startsWith(prefix)) {
      entries.delete(key);
      removed += 1;
    }
  }

  for (const key of Array.from(inflight.keys())) {
    if (!key.startsWith(prefix)) continue;
    versions.set(key, versionOf(key) + 1);
    inflight.delete(key);
    removed += 1;
  }

  return removed;
}
