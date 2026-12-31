import { isIP } from "node:net";

import type { NextRequest } from "next/server";

interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 10 * 60_000;
// Per source IP + username. A typo-heavy user only locks that pair.
const MAX_ATTEMPTS = 8;
// Second-factor verification is also capped; a 6-digit code must not be
// brute-forceable even with a valid password challenge.
export const MAX_MFA_ATTEMPTS = 8;
// Per real client IP across all usernames (password spraying). Skipped when
// the peer address is unknown (see UNKNOWN_CLIENT_IP), so this bucket can
// never turn into the old global lockout.
export const MAX_IP_ATTEMPTS = 40;
// Process-wide backstop for the LAN console. Much higher than the old 60 so
// ordinary typo bursts do not lock every user; it still bounds total
// brute-force traffic and memory use.
export const MAX_GLOBAL_ATTEMPTS = 300;
export const UNKNOWN_CLIENT_IP = "direct";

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

function parseIp(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return isIP(trimmed) === 0 ? null : trimmed;
}

export function getClientIp(request: NextRequest): string {
  // Only honor forwarding headers when a trusted reverse proxy is explicitly
  // configured. The app is published directly on 10.44.77.9:80, so by
  // default a client-controlled X-Forwarded-For must not affect rate limits.
  if (trustProxy()) {
    // Use the LAST valid X-Forwarded-For hop: a proxy that appends
    // (proxy_add_x_forwarded_for) puts the real peer at the end, while the
    // left-most values are attacker-controlled; an overwriting proxy leaves a
    // single entry. X-Real-IP is only a fallback because some proxies forward
    // a client-supplied value unchanged. Non-IP values are rejected rather
    // than used as bucket keys.
    const forwarded = request.headers.get("x-forwarded-for");
    if (forwarded) {
      const hops = forwarded.split(",");
      for (let index = hops.length - 1; index >= 0; index -= 1) {
        const hop = parseIp(hops[index]);
        if (hop) return hop;
      }
    }
    const realIp = parseIp(request.headers.get("x-real-ip"));
    if (realIp) return realIp;
  }

  const socketIp = (request as NextRequest & { ip?: string | null }).ip;
  return parseIp(socketIp) ?? UNKNOWN_CLIENT_IP;
}

export function isKnownClientIp(ip: string): boolean {
  return ip !== UNKNOWN_CLIENT_IP;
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
