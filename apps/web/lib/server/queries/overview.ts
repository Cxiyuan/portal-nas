import type { EventType, OverviewResponse } from "../../types";
import { cached, QUERY_CACHE_TTL_MS } from "../cache";
import { emptyEventCounts } from "../../event-meta";
import type { ResolvedRange } from "../../ranges";
import { chJson, chTable, type ClickHouseParams } from "../clickhouse";
import { recentOnlineSessions } from "./sessions";
import {
  topConnectionDomains,
  topConnectionIps,
  type ConnectionTargetFilters,
} from "./top-targets";
import { chooseTrendBucket, fillTrend, type TrendRow } from "./trend";

async function onlineCounts(): Promise<{
  onlineUsers: number;
  onlineDevices: number;
  activeIps: number;
}> {
  const rows = await chJson<{
    online_users: string | number;
    online_devices: string | number;
    active_ips: string | number;
  }>(
    `SELECT
        uniqExactIf(account, end_ts IS NULL AND principal_type = 'user' AND account != '') AS online_users,
        uniqExactIf(if(mac != '', mac, session_id), end_ts IS NULL AND principal_type = 'device') AS online_devices,
        uniqExactIf(client_ip, end_ts IS NULL) AS active_ips
       FROM ${chTable("auth_sessions_current")}`,
  );

  const row = rows[0];
  return {
    onlineUsers: Number(row?.online_users ?? 0),
    onlineDevices: Number(row?.online_devices ?? 0),
    activeIps: Number(row?.active_ips ?? 0),
  };
}

async function eventCounts(
  range: ResolvedRange,
): Promise<Record<EventType, number>> {
  const rows = await chJson<{ event_type: string; cnt: string | number }>(
    `SELECT event_type, count() AS cnt
       FROM ${chTable("events")}
      WHERE ts >= toDateTime64({from:String}, 3, 'UTC')
        AND ts < toDateTime64({to:String}, 3, 'UTC')
      GROUP BY event_type`,
    { from: range.fromSql, to: range.toSql },
    { max_threads: 2 },
  );

  const counts = emptyEventCounts();
  for (const row of rows) {
    if (
      row.event_type === "dns" ||
      row.event_type === "tls" ||
      row.event_type === "http" ||
      row.event_type === "quic"
    ) {
      counts[row.event_type] = Number(row.cnt) || 0;
    }
  }
  return counts;
}

async function topTargets(range: ResolvedRange) {
  const filters: ConnectionTargetFilters = {
    fromSql: range.fromSql,
    toSql: range.toSql,
  };

  const [domains, ips] = await Promise.all([
    topConnectionDomains(filters, 10),
    topConnectionIps(filters, 10),
  ]);

  return { domains, ips };
}

async function eventTrend(
  range: ResolvedRange,
): Promise<OverviewResponse["trend"]> {
  const bucket = chooseTrendBucket(range.spanMs);
  const params: ClickHouseParams = {
    from: range.fromSql,
    to: range.toSql,
  };
  const rows = await chJson<TrendRow>(
    `SELECT
        toUnixTimestamp64Milli(toDateTime64(toStartOfInterval(ts, INTERVAL ${bucket.sql}), 3, 'UTC')) AS bucket_ms,
        event_type,
        count() AS cnt
       FROM ${chTable("events")}
      WHERE ts >= toDateTime64({from:String}, 3, 'UTC')
        AND ts < toDateTime64({to:String}, 3, 'UTC')
      GROUP BY bucket_ms, event_type
      ORDER BY bucket_ms ASC`,
    params,
    { max_threads: 2 },
  );

  return fillTrend(rows, range.from.getTime(), range.to.getTime(), bucket.ms);
}

export async function getOverview(
  range: ResolvedRange,
): Promise<OverviewResponse> {
  const key = `overview:${range.fromSql}:${range.toSql}`;
  return cached(key, QUERY_CACHE_TTL_MS, () => computeOverview(range));
}

async function computeOverview(
  range: ResolvedRange,
): Promise<OverviewResponse> {
  const [counts, events, targets, recent, trend] = await Promise.all([
    onlineCounts(),
    eventCounts(range),
    topTargets(range),
    recentOnlineSessions(8),
    eventTrend(range),
  ]);

  return {
    onlineUsers: counts.onlineUsers,
    onlineDevices: counts.onlineDevices,
    activeIps: counts.activeIps,
    events,
    topDomains: targets.domains,
    topIps: targets.ips,
    recentSessions: recent,
    trend,
    generatedAt: new Date().toISOString(),
  };
}
