import { isIP } from "node:net";

import type { DomainCount, IpCount } from "../../types";
import {
  chJson,
  chTable,
  type ClickHouseParams,
  type ClickHouseSettings,
} from "../clickhouse";

/**
 * Filters for connection-target aggregations.
 *
 * Domains are counted only from metadata of connections that were actually
 * established: successful HTTP requests (`zeek_http.host`), established TLS
 * sessions (`zeek_ssl.sni`) and observed QUIC handshakes (`zeek_quic.sni`).
 * DNS qnames are never a source here.
 */
export interface ConnectionTargetFilters {
  fromSql: string;
  toSql: string;
  /** Restrict to one connection kind; dns never contributes targets. */
  kind?: "http" | "tls" | "quic";
  account?: string;
  ip?: string;
  domain?: string;
  q?: string;
  identity?: "mapped" | "unmapped";
}

interface TargetCountRow {
  target: string;
  cnt: string | number;
}

// Keep the same bounded-memory profile as the other dashboard queries. The
// ClickHouse container is shared with polling clients and one query slot.
const TARGET_SETTINGS: ClickHouseSettings = {
  max_threads: 2,
  max_bytes_before_external_group_by: "268435456",
  max_bytes_before_external_sort: "268435456",
};

// Fetch extra normalized groups so Node-side validation cannot leave the
// final Top N with fewer rows than exist in the range.
const MIN_SQL_ROWS = 500;

function connectionBranch(
  table: "zeek_http" | "zeek_ssl" | "zeek_quic",
  filters: ConnectionTargetFilters,
  includeName: boolean,
): string {
  const isHttp = table === "zeek_http";
  const nameColumn = isHttp ? "host" : "sni";
  // Same success definition as the events view: HTTP 2xx/3xx plus the
  // historical status_code=0 unknown bucket; TLS must be established. A QUIC
  // log row already represents an observed QUIC handshake, so it has no
  // additional success column.
  const conditions = [
    "ts >= toDateTime64({from:String}, 3, 'UTC')",
    "ts < toDateTime64({to:String}, 3, 'UTC')",
  ];
  if (isHttp) {
    conditions.push(
      "(status_code = 0 OR (status_code >= 200 AND status_code < 400))",
    );
  } else if (table === "zeek_ssl") {
    conditions.push("established = 1");
  }

  if (filters.ip) conditions.push("client_ip = {ip:String}");
  if (filters.domain) {
    conditions.push(
      `positionCaseInsensitive(${nameColumn}, {domain:String}) > 0`,
    );
  }
  if (filters.q) {
    conditions.push(
      `positionCaseInsensitive(${nameColumn}, {q:String}) > 0`,
    );
  }
  if (filters.account) {
    // Narrow the scan before the ASOF join, same as events buildBase(). The
    // outer account predicate after the join remains the authority.
    conditions.push(
      `client_ip IN (SELECT client_ip FROM ${chTable("auth_sessions")} FINAL WHERE account = {account:String})`,
    );
  }

  const columns = includeName
    ? `ts, client_ip, server_ip, ${nameColumn} AS name`
    : "ts, client_ip, server_ip";

  return `SELECT ${columns}
            FROM ${chTable(table)}
           WHERE ${conditions.join(" AND ")}`;
}

function connectionUnion(
  filters: ConnectionTargetFilters,
  includeName: boolean,
): string {
  const branches: string[] = [];
  if (!filters.kind || filters.kind === "http") {
    branches.push(connectionBranch("zeek_http", filters, includeName));
  }
  if (!filters.kind || filters.kind === "tls") {
    branches.push(connectionBranch("zeek_ssl", filters, includeName));
  }
  if (!filters.kind || filters.kind === "quic") {
    branches.push(connectionBranch("zeek_quic", filters, includeName));
  }
  return branches.join(" UNION ALL ");
}

function connectionParams(
  filters: ConnectionTargetFilters,
): ClickHouseParams {
  const params: ClickHouseParams = {
    from: filters.fromSql,
    to: filters.toSql,
  };
  if (filters.ip) params.ip = filters.ip;
  if (filters.account) params.account = filters.account;
  if (filters.domain) params.domain = filters.domain;
  if (filters.q) params.q = filters.q;
  return params;
}

/**
 * Session window used to resolve the account of a connection. Mirrors the
 * ASOF JOIN used by the events list so account filtering has one semantic.
 */
function sessionsSource(filters: ConnectionTargetFilters): string {
  const conditions = [
    "start_ts < toDateTime64({to:String}, 3, 'UTC')",
    "(end_ts IS NULL OR end_ts >= toDateTime64({from:String}, 3, 'UTC'))",
  ];
  if (filters.account) conditions.push("account = {account:String}");
  if (filters.ip) conditions.push("client_ip = {ip:String}");
  return `(SELECT session_id, account, principal_type, client_ip, start_ts, end_ts
             FROM ${chTable("auth_sessions")} FINAL
            WHERE ${conditions.join(" AND ")})`;
}

function sessionContext(filters: ConnectionTargetFilters): {
  join: string;
  where: string[];
} {
  if (!filters.account && !filters.identity) {
    return { join: "", where: [] };
  }

  const join = `ASOF LEFT JOIN ${sessionsSource(filters)} s
                  ON n.client_ip = s.client_ip AND n.ts >= s.start_ts`;
  const where = [
    "s.session_id != ''",
    "(s.end_ts IS NULL OR n.ts < s.end_ts)",
  ];
  if (filters.account) where.push("s.account = {account:String}");
  if (filters.identity === "mapped") {
    where.push("s.account != ''");
  } else if (filters.identity === "unmapped") {
    where.push("s.account = ''");
  }
  return { join, where };
}

function normalizeDomainName(value: string): string | null {
  let name = value.trim();
  if (!name) return null;

  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    if (end <= 1) return null;
    name = name.slice(1, end);
  } else if (isIP(name) === 0) {
    name = name.replace(/:\d+$/, "");
  }

  name = name.trim().replace(/\.+$/, "").toLowerCase();
  if (!name || isIP(name) !== 0) return null;
  if (!name.includes(".")) return null;
  if (!/^[a-z0-9_]([a-z0-9._-]*[a-z0-9_])?$/.test(name)) return null;
  return name;
}

function aggregateDomains(
  rows: TargetCountRow[],
  limit: number,
): DomainCount[] {
  const domains = new Map<string, number>();
  for (const row of rows) {
    const domain = normalizeDomainName(String(row.target ?? ""));
    if (!domain) continue;
    domains.set(domain, (domains.get(domain) ?? 0) + (Number(row.cnt) || 0));
  }
  return Array.from(domains, ([domain, count]) => ({ domain, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

function aggregateIps(rows: TargetCountRow[], limit: number): IpCount[] {
  const ips = new Map<string, number>();
  for (const row of rows) {
    const ip = String(row.target ?? "").trim();
    if (isIP(ip) === 0) continue;
    ips.set(ip, (ips.get(ip) ?? 0) + (Number(row.cnt) || 0));
  }
  return Array.from(ips, ([ip, count]) => ({ ip, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/**
 * Top domains from successful HTTP Host headers, established TLS SNI and
 * observed QUIC SNI. DNS qnames, IP literals, empty names and placeholder
 * names are excluded. Ports, trailing dots and case are normalized before
 * grouping.
 */
export async function topConnectionDomains(
  filters: ConnectionTargetFilters,
  limit: number,
): Promise<DomainCount[]> {
  const { join, where } = sessionContext(filters);
  const conditions = [
    "n.name != ''",
    "position(n.name, '.') > 0",
    "NOT isIPv4String(n.name)",
    "NOT isIPv6String(n.name)",
    "match(n.name, '^[a-z0-9_]([a-z0-9._-]*[a-z0-9_])?$')",
    ...where,
  ];

  const rows = await chJson<TargetCountRow>(
    `WITH conn AS (
        ${connectionUnion(filters, true)}
     ),
     names AS (
       SELECT ts, client_ip, server_ip,
              trimBoth(
                if(startsWith(name, '[') AND position(name, ']') > 2,
                   substring(name, 2, position(name, ']') - 2),
                   name)
              ) AS name
         FROM conn
     ),
     hostport AS (
       SELECT ts, client_ip, server_ip,
              if(isIPv6String(trimRight(name, '.')),
                 trimRight(name, '.'),
                 replaceRegexpOne(trimRight(name, '.'), ':[0-9]+$', '')) AS name
         FROM names
     ),
     normalized AS (
       SELECT ts, client_ip, server_ip, lower(trimRight(name, '.')) AS name
         FROM hostport
     )
     SELECT n.name AS target, count() AS cnt
       FROM normalized n
       ${join}
      WHERE ${conditions.join(" AND ")}
      GROUP BY target
      ORDER BY cnt DESC
      LIMIT {limit:UInt32}`,
    {
      ...connectionParams(filters),
      limit: Math.max(limit * 10, MIN_SQL_ROWS),
    },
    TARGET_SETTINGS,
  );

  return aggregateDomains(rows, limit);
}

/**
 * Top destination IPs from the same successful HTTP / established TLS /
 * observed QUIC connections, using the actual `server_ip` rather than parsing
 * Host values.
 */
export async function topConnectionIps(
  filters: ConnectionTargetFilters,
  limit: number,
): Promise<IpCount[]> {
  const { join, where } = sessionContext(filters);
  const conditions = [
    "(isIPv4String(n.server_ip) OR isIPv6String(n.server_ip))",
    ...where,
  ];

  const rows = await chJson<TargetCountRow>(
    `WITH conn AS (
        ${connectionUnion(filters, false)}
     )
     SELECT n.server_ip AS target, count() AS cnt
       FROM conn n
       ${join}
      WHERE ${conditions.join(" AND ")}
      GROUP BY target
      ORDER BY cnt DESC
      LIMIT {limit:UInt32}`,
    {
      ...connectionParams(filters),
      limit: Math.max(limit * 10, MIN_SQL_ROWS),
    },
    TARGET_SETTINGS,
  );

  return aggregateIps(rows, limit);
}
