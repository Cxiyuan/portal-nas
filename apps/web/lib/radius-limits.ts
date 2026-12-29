export const DEFAULT_CONCURRENT_LIMIT = 3;
export const MIN_CONCURRENT_LIMIT = 1;
export const MAX_CONCURRENT_LIMIT = 6;

export const CONCURRENT_LIMIT_VALUES = [1, 2, 3, 4, 5, 6] as const;

export const SIMULTANEOUS_USE_ATTRIBUTE = "Simultaneous-Use";

/**
 * Parses a stored Simultaneous-Use value into a supported concurrency limit.
 * Anything outside 1-6 (including non-numeric legacy values) is treated as
 * "not set" so the caller can fall back to the group value or the default.
 */
export function parseConcurrentLimit(
  value: string | number | null | undefined,
): number | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? String(value) : value;
  if (!/^[1-6]$/.test(text)) return null;
  return Number(text);
}
