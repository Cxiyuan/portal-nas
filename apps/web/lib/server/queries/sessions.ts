import type {
  RecentSession,
  SessionItem,
  SessionsResponse,
} from "../../types";
import { chJson, chTable, type ClickHouseParams } from "../clickhouse";

export interface SessionFilters {
  state: "online" | "history";
  account?: string;
  ip?: string;
  fromSql?: string;
  toSql?: string;
}

export interface RawSessionRow {
  session_id: string;
  account: string;
  principal_type: string;
  client_ip: string;
  mac: string;
  start_ms: string | number;
  end_ms: string | number | null;
  bytes_in: string | number;
  bytes_out: string | number;
  auth_method: string;
  zone: string | number;
  nas_id: string;
  end_reason: string;
}

export const SESSION_SELECT_COLUMNS = `
  session_id AS session_id,
  account AS account,
  principal_type AS principal_type,
  client_ip AS client_ip,
  mac AS mac,
  toUnixTimestamp64Milli(start_ts) AS start_ms,
  toUnixTimestamp64Milli(end_ts) AS end_ms,
  bytes_in AS bytes_in,
  bytes_out AS bytes_out,
  auth_method AS auth_method,
  zone AS zone,
  nas_id AS nas_id,
  end_reason AS end_reason`;

function isoFromMs(
  value: string | number | null | undefined,
): string | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Number(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function mapSessionRow(row: RawSessionRow): SessionItem {
  return {
    sessionId: row.session_id,
    account: row.account ?? "",
    principalType: row.principal_type ?? "",
    ip: row.client_ip,
    mac: row.mac ?? "",
    start: isoFromMs(row.start_ms) ?? "",
    end: isoFromMs(row.end_ms),
    bytesIn: Number(row.bytes_in) || 0,
    bytesOut: Number(row.bytes_out) || 0,
    authMethod: row.auth_method ?? "",
    zone: Number(row.zone) || 0,
    nasId: row.nas_id ?? "",
    endReason: row.end_reason ?? "",
  };
}

interface SessionWhere {
  sql: string;
  params: ClickHouseParams;
}

function buildWhere(filters: SessionFilters): SessionWhere {
  const params: ClickHouseParams = {};
  const conditions = [
    filters.state === "online" ? "end_ts IS NULL" : "end_ts IS NOT NULL",
  ];

  if (filters.account) {
    conditions.push(
      "positionCaseInsensitive(account, {account:String}) > 0",
    );
    params.account = filters.account;
  }
  if (filters.ip) {
    conditions.push("position(client_ip, {ip:String}) > 0");
    params.ip = filters.ip;
  }
  if (filters.fromSql && filters.toSql) {
    conditions.push(
      "start_ts >= toDateTime64({from:String}, 3, 'UTC') AND start_ts < toDateTime64({to:String}, 3, 'UTC')",
    );
    params.from = filters.fromSql;
    params.to = filters.toSql;
  }

  return { sql: conditions.join(" AND "), params };
}

export async function searchSessions(
  filters: SessionFilters,
  page: number,
  pageSize: number,
): Promise<SessionsResponse> {
  const where = buildWhere(filters);
  const table = chTable("auth_sessions_current");
  const offset = (page - 1) * pageSize;

  const [totalRows, rows] = await Promise.all([
    chJson<{ total: string | number }>(
      `SELECT count() AS total FROM ${table} WHERE ${where.sql}`,
      where.params,
    ),
    chJson<RawSessionRow>(
      `SELECT ${SESSION_SELECT_COLUMNS}
         FROM ${table}
        WHERE ${where.sql}
        ORDER BY start_ts DESC, session_id DESC
        LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
      { ...where.params, limit: pageSize, offset },
    ),
  ]);

  return {
    items: rows.map(mapSessionRow),
    total: Number(totalRows[0]?.total ?? 0),
    page,
    pageSize,
    state: filters.state,
  };
}

export async function exportSessions(
  filters: SessionFilters,
  limit: number,
): Promise<SessionItem[]> {
  const where = buildWhere(filters);
  const table = chTable("auth_sessions_current");
  const rows = await chJson<RawSessionRow>(
    `SELECT ${SESSION_SELECT_COLUMNS}
       FROM ${table}
      WHERE ${where.sql}
      ORDER BY start_ts DESC, session_id DESC
      LIMIT {limit:UInt32}`,
    { ...where.params, limit },
  );
  return rows.map(mapSessionRow);
}

export async function recentOnlineSessions(
  limit: number,
): Promise<RecentSession[]> {
  const table = chTable("auth_sessions_current");
  const rows = await chJson<{
    session_id: string;
    account: string;
    principal_type: string;
    client_ip: string;
    mac: string;
    start_ms: string | number;
  }>(
    `SELECT
        session_id AS session_id,
        account AS account,
        principal_type AS principal_type,
        client_ip AS client_ip,
        mac AS mac,
        toUnixTimestamp64Milli(start_ts) AS start_ms
       FROM ${table}
      WHERE end_ts IS NULL
      ORDER BY start_ts DESC
      LIMIT {limit:UInt32}`,
    { limit },
  );

  return rows.map((row) => {
    const start = isoFromMs(row.start_ms) ?? "";
    return {
      sessionId: row.session_id,
      account: row.account ?? "",
      principalType: row.principal_type ?? "",
      ip: row.client_ip,
      mac: row.mac ?? "",
      start,
      since: start,
    };
  });
}
