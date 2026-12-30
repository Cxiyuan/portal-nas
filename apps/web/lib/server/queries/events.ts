import type {
  DomainCount,
  EventItem,
  EventsResponse,
  EventType,
  TrendPoint,
} from "../../types";
import { emptyEventCounts } from "../../event-meta";
import { cached, QUERY_CACHE_TTL_MS } from "../cache";
import { chJson, chTable, type ClickHouseParams } from "../clickhouse";
import { topConnectionDomains } from "./top-targets";
import { chooseTrendBucket, fillTrend, type TrendRow } from "./trend";

export interface EventFilters {
  fromSql: string;
  toSql: string;
  fromMs: number;
  toMs: number;
  type?: EventType;
  account?: string;
  ip?: string;
  /** Destination (server) IP of the connection, e.g. from Top IP. */
  serverIp?: string;
  domain?: string;
  q?: string;
  identity?: "mapped" | "unmapped";
}

interface RawEventRow {
  ts_ms: string | number;
  event_type: string;
  account: string;
  principal_type: string;
  client_ip: string;
  server_ip: string;
  host: string;
  target: string;
  detail: string;
  uid: string;
  community_id: string;
}

interface BaseEventQuery {
  sql: string;
  params: ClickHouseParams;
  outerWhere: string;
}

function sessionsSource(filters: EventFilters): string {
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

/**
 * Pushdown predicates shared by the item, page and count queries. Keeping
 * them in one place guarantees the total count and the page agree.
 */
function eventFilterConditions(
  filters: EventFilters,
  params: ClickHouseParams,
): string[] {
  const conditions = [
    "e.ts >= toDateTime64({from:String}, 3, 'UTC')",
    "e.ts < toDateTime64({to:String}, 3, 'UTC')",
  ];

  if (filters.type) {
    conditions.push("e.event_type = {eventType:String}");
    params.eventType = filters.type;
  }
  if (filters.ip) {
    conditions.push("e.client_ip = {ip:String}");
    params.ip = filters.ip;
  }
  if (filters.serverIp) {
    conditions.push("e.server_ip = {serverIp:String}");
    params.serverIp = filters.serverIp;
  }
  if (filters.domain) {
    conditions.push("positionCaseInsensitive(e.host, {domain:String}) > 0");
    params.domain = filters.domain;
  }
  if (filters.q) {
    conditions.push(
      "positionCaseInsensitive(concat(e.host, ' ', e.target, ' ', e.detail), {q:String}) > 0",
    );
    params.q = filters.q;
  }
  if (filters.account) {
    // Restrict the event scan to IPs that ever belonged to this account before
    // the ASOF join. The outer account predicate remains the authority.
    conditions.push(
      `e.client_ip IN (SELECT client_ip FROM ${chTable("auth_sessions")} FINAL WHERE account = {account:String})`,
    );
    params.account = filters.account;
  }
  return conditions;
}

function buildBase(
  filters: EventFilters,
  mode: "full" | "agg" = "full",
): BaseEventQuery {
  const params: ClickHouseParams = {
    from: filters.fromSql,
    to: filters.toSql,
  };

  const conditions = eventFilterConditions(filters, params);

  const active =
    "s.session_id != '' AND (s.end_ts IS NULL OR e.ts < s.end_ts)";

  const columns =
    mode === "agg" && !filters.q
      ? `toUnixTimestamp64Milli(e.ts) AS ts_ms,
      e.ts AS ts,
      e.event_type AS event_type,
      if(${active}, s.account, '') AS account,
      if(${active}, s.principal_type, '') AS principal_type,
      e.client_ip AS client_ip,
      e.server_ip AS server_ip,
      e.host AS host,
      e.success AS success`
      : `toUnixTimestamp64Milli(e.ts) AS ts_ms,
      e.ts AS ts,
      e.event_type AS event_type,
      if(${active}, s.account, '') AS account,
      if(${active}, s.principal_type, '') AS principal_type,
      e.client_ip AS client_ip,
      e.server_ip AS server_ip,
      e.host AS host,
      e.target AS target,
      e.detail AS detail,
      e.success AS success,
      e.uid AS uid,
      e.community_id AS community_id`;

  const sql = `
    SELECT
      ${columns}
    FROM ${chTable("events")} e
    ASOF LEFT JOIN ${sessionsSource(filters)} s
      ON e.client_ip = s.client_ip AND e.ts >= s.start_ts
    WHERE ${conditions.join(" AND ")}`;

  const outer: string[] = [];
  if (filters.account) {
    outer.push("account = {account:String}");
    params.account = filters.account;
  }
  if (filters.identity === "mapped") {
    outer.push("account != ''");
  } else if (filters.identity === "unmapped") {
    outer.push("account = ''");
  }

  return {
    sql,
    params,
    outerWhere: outer.length > 0 ? ` WHERE ${outer.join(" AND ")}` : "",
  };
}

function buildPageBase(filters: EventFilters): BaseEventQuery {
  const params: ClickHouseParams = {
    from: filters.fromSql,
    to: filters.toSql,
  };
  const conditions = eventFilterConditions(filters, params);

  return {
    params,
    outerWhere: "",
    sql: `
      SELECT
        toUnixTimestamp64Milli(e.ts) AS ts_ms,
        e.ts AS ts,
        e.event_type AS event_type,
        e.client_ip AS client_ip,
        e.server_ip AS server_ip,
        e.host AS host,
        e.target AS target,
        e.detail AS detail,
        e.uid AS uid,
        e.community_id AS community_id
      FROM ${chTable("events")} e
      WHERE ${conditions.join(" AND ")}`,
  };
}

function isoFromMs(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Number(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function mapRow(row: RawEventRow): EventItem {
  const account = (row.account ?? "").trim();
  const principalType = (row.principal_type ?? "").trim();
  return {
    ts: isoFromMs(row.ts_ms) ?? "",
    type: row.event_type as EventType,
    account: account || null,
    identityStatus: account ? "mapped" : "unmapped",
    principalType: principalType || null,
    ip: row.client_ip,
    serverIp: row.server_ip ?? "",
    host: row.host,
    target: row.target,
    detail: row.detail,
    uid: row.uid,
    communityId: row.community_id,
  };
}

async function queryItems(
  filters: EventFilters,
  base: BaseEventQuery,
  limit: number,
  offset: number,
  order: "asc" | "desc",
): Promise<EventItem[]> {
  const direction = order === "asc" ? "ASC" : "DESC";

  // Fast path for the normal events page (no account/identity filter): take
  // the page of events first, then ASOF-join only those rows. The previous
  // form joined the whole 24h range and could not push the LIMIT through the
  // join, so ClickHouse read every long URI in zeek_http and hit its memory
  // limit under 5s polling.
  if (!filters.account && !filters.identity) {
    const page = buildPageBase(filters);
    const rows = await chJson<RawEventRow>(
      `SELECT p.ts_ms, p.event_type,
              if(s.session_id != '' AND (s.end_ts IS NULL OR p.ts < s.end_ts), s.account, '') AS account,
              if(s.session_id != '' AND (s.end_ts IS NULL OR p.ts < s.end_ts), s.principal_type, '') AS principal_type,
              p.client_ip, p.server_ip, p.host, p.target, p.detail, p.uid, p.community_id
         FROM (
           SELECT ts_ms, ts, event_type, client_ip, server_ip, host, target, detail, uid,
                  community_id
             FROM (${page.sql}) e
            ORDER BY ts ${direction}, uid ${direction}, event_type ${direction}
            LIMIT {limit:UInt32} OFFSET {offset:UInt32}
         ) p
         ASOF LEFT JOIN ${sessionsSource(filters)} s
           ON p.client_ip = s.client_ip AND p.ts >= s.start_ts
        ORDER BY p.ts ${direction}, p.uid ${direction}, p.event_type ${direction}`,
      { ...page.params, limit, offset },
      { max_threads: 2 },
    );
    return rows.map(mapRow);
  }

  const rows = await chJson<RawEventRow>(
    `SELECT ts_ms, event_type, account, principal_type, client_ip,
            server_ip, host, target, detail, uid, community_id
       FROM (${base.sql}) t
       ${base.outerWhere}
      ORDER BY ts_ms ${direction}, uid ${direction}, event_type ${direction}
      LIMIT {limit:UInt32} OFFSET {offset:UInt32}`,
    { ...base.params, limit, offset },
    {
      max_threads: 2,
      max_bytes_before_external_sort: "268435456",
    },
  );
  return rows.map(mapRow);
}

export async function searchEvents(
  filters: EventFilters,
  page: number,
  pageSize: number,
  order: "asc" | "desc",
): Promise<EventsResponse> {
  const key = `events:${JSON.stringify(filters)}:${page}:${pageSize}:${order}`;
  return cached(key, QUERY_CACHE_TTL_MS, () =>
    computeSearchEvents(filters, page, pageSize, order),
  );
}

/**
 * Total count for the events pagination.
 *
 * The common events view (no account/identity filter) counts the event table
 * directly: no ASOF join, only the time/type/IP/domain/q predicates that
 * ClickHouse can push down. An account or identity filter still needs the
 * session window, but the count query projects no payload columns, so it
 * reads far less than the old range-wide aggregate join.
 */
async function computeEventTotal(filters: EventFilters): Promise<number> {
  const params: ClickHouseParams = {
    from: filters.fromSql,
    to: filters.toSql,
  };
  const conditions = eventFilterConditions(filters, params);

  if (!filters.account && !filters.identity) {
    const rows = await chJson<{ total: string | number }>(
      `SELECT count() AS total
         FROM ${chTable("events")} e
        WHERE ${conditions.join(" AND ")}`,
      params,
      { max_threads: 2 },
    );
    return Number(rows[0]?.total ?? 0);
  }

  const active =
    "s.session_id != '' AND (s.end_ts IS NULL OR e.ts < s.end_ts)";
  const predicates = [...conditions];
  if (filters.account) {
    // sessionsSource() already restricts the join to this account; require
    // the event to fall inside the resolved session window.
    predicates.push(`(${active})`);
  }
  if (filters.identity === "mapped") {
    predicates.push(`(${active}) AND s.account != ''`);
  } else if (filters.identity === "unmapped") {
    predicates.push(`((NOT (${active})) OR s.account = '')`);
  }

  const rows = await chJson<{ total: string | number }>(
    `SELECT count() AS total
       FROM ${chTable("events")} e
       ASOF LEFT JOIN ${sessionsSource(filters)} s
         ON e.client_ip = s.client_ip AND e.ts >= s.start_ts
      WHERE ${predicates.join(" AND ")}`,
    params,
    { max_threads: 2 },
  );
  return Number(rows[0]?.total ?? 0);
}

async function computeSearchEvents(
  filters: EventFilters,
  page: number,
  pageSize: number,
  order: "asc" | "desc",
): Promise<EventsResponse> {
  const base = buildBase(filters);
  const offset = (page - 1) * pageSize;

  const [total, items] = await Promise.all([
    computeEventTotal(filters),
    queryItems(filters, base, pageSize, offset, order),
  ]);

  return {
    items,
    total,
    page,
    pageSize,
    order,
  };
}

export async function exportEvents(
  filters: EventFilters,
  limit: number,
  order: "asc" | "desc" = "desc",
): Promise<EventItem[]> {
  return queryItems(filters, buildBase(filters), limit, 0, order);
}

export async function getResolvedEventCounts(
  filters: EventFilters,
): Promise<Record<EventType, number>> {
  const base = buildBase(filters, "agg");
  const rows = await chJson<{ event_type: string; cnt: string | number }>(
    `SELECT event_type, count() AS cnt
       FROM (${base.sql}) t${base.outerWhere}
      GROUP BY event_type`,
    base.params,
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

export async function getResolvedTopDomains(
  filters: EventFilters,
  limit: number,
): Promise<DomainCount[]> {
  // DNS qnames are not a connection source. HTTP, TLS and QUIC each map to
  // their own connection branch; with no type filter all three are counted.
  const kind = filters.type;
  if (kind === "dns") {
    return [];
  }

  return topConnectionDomains(
    {
      fromSql: filters.fromSql,
      toSql: filters.toSql,
      kind,
      account: filters.account,
      ip: filters.ip,
      domain: filters.domain,
      q: filters.q,
      identity: filters.identity,
    },
    limit,
  );
}

export async function getResolvedEventTimeline(
  filters: EventFilters,
): Promise<TrendPoint[]> {
  const base = buildBase(filters, "agg");
  const bucket = chooseTrendBucket(filters.toMs - filters.fromMs);

  const rows = await chJson<TrendRow>(
    `SELECT
        toUnixTimestamp64Milli(toDateTime64(toStartOfInterval(ts, INTERVAL ${bucket.sql}), 3, 'UTC')) AS bucket_ms,
        event_type,
        count() AS cnt
       FROM (${base.sql}) t${base.outerWhere}
      GROUP BY bucket_ms, event_type
      ORDER BY bucket_ms ASC`,
    base.params,
    { max_threads: 2 },
  );

  return fillTrend(rows, filters.fromMs, filters.toMs, bucket.ms);
}
