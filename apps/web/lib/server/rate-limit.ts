import type { NextRequest } from "next/server";

interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 10 * 60_000;
const MAX_ATTEMPTS = 8;
export const MAX_GLOBAL_ATTEMPTS = 60;
const buckets = new Map<string, Bucket>();

function prune(now: number): void {
  if (buckets.size < 1000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

function trustProxy(): boolean {
  return ["1", "true", "yes", "on"].includes(
    (process.env.TRUST_PROXY ?? "").trim().toLowerCase(),
  );
}

export function getClientIp(request: NextRequest): string {
  // Only honor forwarding headers when a trusted reverse proxy is explicitly
  // configured. The app is published directly on 10.44.77.9:80, so by
  // default a client-controlled X-Forwarded-For must not affect rate limits.
  if (trustProxy()) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp) return realIp;
  }

  const socketIp = (request as NextRequest & { ip?: string | null }).ip;
  return socketIp?.trim() || "direct";
}

export function isLoginRateLimited(
  key: string,
  maxAttempts = MAX_ATTEMPTS,
): boolean {
  const bucket = buckets.get(key);
  if (!bucket) return false;
  if (bucket.resetAt <= Date.now()) {
    buckets.delete(key);
    return false;
  }
  return bucket.count >= maxAttempts;
}

export function recordLoginFailure(key: string): void {
  const now = Date.now();
  prune(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  bucket.count += 1;
}

export function resetLoginFailures(key: string): void {
  buckets.delete(key);
}
