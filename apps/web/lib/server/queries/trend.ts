import type { EventType, TrendPoint } from "../../types";

export interface TrendBucket {
  sql: string;
  ms: number;
}

export interface TrendRow {
  bucket_ms: string | number;
  event_type: string;
  cnt: string | number;
}

export function chooseTrendBucket(spanMs: number): TrendBucket {
  if (spanMs <= 2 * 3_600_000) {
    return { sql: "5 MINUTE", ms: 5 * 60_000 };
  }
  if (spanMs <= 12 * 3_600_000) {
    return { sql: "30 MINUTE", ms: 30 * 60_000 };
  }
  if (spanMs <= 48 * 3_600_000) {
    return { sql: "1 HOUR", ms: 3_600_000 };
  }
  if (spanMs <= 8 * 86_400_000) {
    return { sql: "6 HOUR", ms: 6 * 3_600_000 };
  }
  return { sql: "1 DAY", ms: 86_400_000 };
}

function zeroCounts(): Record<EventType, number> {
  return { dns: 0, tls: 0, http: 0, quic: 0 };
}

function isEventType(value: string): value is EventType {
  return (
    value === "dns" || value === "tls" || value === "http" || value === "quic"
  );
}

export function fillTrend(
  rows: TrendRow[],
  fromMs: number,
  toMs: number,
  bucketMs: number,
): TrendPoint[] {
  const byBucket = new Map<number, Record<EventType, number>>();

  for (const row of rows) {
    const bucket = Number(row.bucket_ms);
    if (!Number.isFinite(bucket)) continue;
    const entry = byBucket.get(bucket) ?? zeroCounts();
    if (isEventType(row.event_type)) {
      entry[row.event_type] = Number(row.cnt) || 0;
    }
    byBucket.set(bucket, entry);
  }

  const start = Math.floor(fromMs / bucketMs) * bucketMs;
  const points: TrendPoint[] = [];
  for (
    let timestamp = start;
    timestamp < toMs && points.length < 1000;
    timestamp += bucketMs
  ) {
    const counts = byBucket.get(timestamp) ?? zeroCounts();
    points.push({
      time: new Date(timestamp).toISOString(),
      dns: counts.dns,
      tls: counts.tls,
      http: counts.http,
      quic: counts.quic,
    });
  }

  return points;
}
