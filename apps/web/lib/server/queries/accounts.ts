import type {
  AccountDetailResponse,
  AccountIpHistory,
} from "../../types";
import type { ResolvedRange } from "../../ranges";
import { cached, QUERY_CACHE_TTL_MS } from "../cache";
import { chJson, chTable } from "../clickhouse";
import {
  getResolvedEventCounts,
  getResolvedEventTimeline,
  getResolvedTopDomains,
  type EventFilters,
} from "./events";
import {
  mapSessionRow,
  SESSION_SELECT_COLUMNS,
  type RawSessionRow,
} from "./sessions";

interface RawIpRow {
  ip: string;
  first_ms: string | number;
  last_end_ms: string | number | null;
  open_sessions: string | number;
  sessions: string | number;
}

function isoFromMs(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Number(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

async function accountIps(
  account: string,
  range: ResolvedRange,
): Promise<AccountIpHistory[]> {
  const rows = await chJson<RawIpRow>(
    `SELECT
        client_ip AS ip,
        toUnixTimestamp64Milli(min(start_ts)) AS first_ms,
        toUnixTimestamp64Milli(max(end_ts)) AS last_end_ms,
        countIf(end_ts IS NULL) AS open_sessions,
        uniqExact(session_id) AS sessions
       FROM ${chTable("auth_sessions_current")}
      WHERE account = {account:String}
        AND start_ts < toDateTime64({to:String}, 3, 'UTC')
        AND (end_ts IS NULL OR end_ts >= toDateTime64({from:String}, 3, 'UTC'))
      GROUP BY client_ip
      ORDER BY open_sessions DESC, last_end_ms DESC, first_ms DESC`,
    { account, from: range.fromSql, to: range.toSql },
  );

  const nowIso = new Date().toISOString();
  return rows.map((row) => ({
    ip: row.ip,
    first: isoFromMs(row.first_ms) ?? "",
    last:
      Number(row.open_sessions) > 0
        ? nowIso
        : isoFromMs(row.last_end_ms) ?? "",
    sessions: Number(row.sessions) || 0,
  }));
}

async function accountSessions(
  account: string,
  range: ResolvedRange,
): Promise<RawSessionRow[]> {
  return chJson<RawSessionRow>(
    `SELECT ${SESSION_SELECT_COLUMNS}
       FROM ${chTable("auth_sessions_current")}
      WHERE account = {account:String}
        AND start_ts < toDateTime64({to:String}, 3, 'UTC')
        AND (end_ts IS NULL OR end_ts >= toDateTime64({from:String}, 3, 'UTC'))
      ORDER BY start_ts DESC, session_id DESC
      LIMIT 100`,
    { account, from: range.fromSql, to: range.toSql },
  );
}

async function accountSessionTotal(
  account: string,
  range: ResolvedRange,
): Promise<number> {
  const rows = await chJson<{ total: string | number }>(
    `SELECT uniqExact(session_id) AS total
       FROM ${chTable("auth_sessions_current")}
      WHERE account = {account:String}
        AND start_ts < toDateTime64({to:String}, 3, 'UTC')
        AND (end_ts IS NULL OR end_ts >= toDateTime64({from:String}, 3, 'UTC'))`,
    { account, from: range.fromSql, to: range.toSql },
  );
  return Number(rows[0]?.total ?? 0);
}

export async function getAccountDetail(
  account: string,
  range: ResolvedRange,
): Promise<AccountDetailResponse> {
  const key = `account:${account}:${range.fromSql}:${range.toSql}`;
  return cached(key, QUERY_CACHE_TTL_MS, () =>
    computeAccountDetail(account, range),
  );
}

async function computeAccountDetail(
  account: string,
  range: ResolvedRange,
): Promise<AccountDetailResponse> {
  const filters: EventFilters = {
    fromSql: range.fromSql,
    toSql: range.toSql,
    fromMs: range.from.getTime(),
    toMs: range.to.getTime(),
    account,
  };

  const [eventCounts, topDomains, timeline, ips, rawSessions, sessionTotal] =
    await Promise.all([
      getResolvedEventCounts(filters),
      getResolvedTopDomains(filters, 10),
      getResolvedEventTimeline(filters),
      accountIps(account, range),
      accountSessions(account, range),
      accountSessionTotal(account, range),
    ]);

  const sessions = rawSessions.map(mapSessionRow);
  const eventsTotal = Object.values(eventCounts).reduce(
    (sum, count) => sum + count,
    0,
  );

  return {
    account,
    range: { from: range.fromIso, to: range.toIso },
    ips,
    topDomains,
    eventCounts,
    sessions,
    timeline,
    totals: { events: eventsTotal, sessions: sessionTotal },
    generatedAt: new Date().toISOString(),
  };
}
