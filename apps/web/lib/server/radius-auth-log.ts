import type { RowDataPacket } from "mysql2";

import type {
  RadiusAuthLogEntry,
  RadiusAuthLogResponse,
} from "../types";
import { getPool, radiusTable } from "./mariadb";

const AUTH_LOG_TABLE = radiusTable("radpostauth");

// ops-agent probes POST auth as this synthetic account every 10-15 s; keep
// those rows out of the auth log page (real users are never filtered).
const HEALTH_PROBE_USERNAME = "__audit_health_probe__";

export type RadiusAuthLogRange = "1h" | "24h" | "7d" | "30d" | "all";
export type RadiusAuthLogReply = "Access-Accept" | "Access-Reject";

const RANGE_INTERVALS: Record<RadiusAuthLogRange, string | null> = {
  "1h": "1 HOUR",
  "24h": "24 HOUR",
  "7d": "7 DAY",
  "30d": "30 DAY",
  all: null,
};

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

// The pool uses dateStrings, but handle a Date as well so a future config
// change cannot leak a non-ISO timestamp into the API.
function toIsoString(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  if (typeof value === "string" && value.length > 0) {
    const parsed = new Date(value.replace(" ", "T"));
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return "";
}

function mapEntry(row: RowDataPacket): RadiusAuthLogEntry {
  return {
    id: Number(row.id),
    username: String(row.username ?? ""),
    reply: String(row.reply ?? ""),
    authdate: toIsoString(row.authdate),
    class:
      row.class === null || row.class === undefined
        ? null
        : String(row.class),
  };
}

export interface RadiusAuthLogQuery {
  q?: string;
  reply?: RadiusAuthLogReply;
  range?: RadiusAuthLogRange;
  page: number;
  pageSize: number;
}

export async function listRadiusAuthLog(
  input: RadiusAuthLogQuery,
): Promise<RadiusAuthLogResponse> {
  const pool = getPool();
  const offset = (input.page - 1) * input.pageSize;

  const conditions: string[] = ["username <> ?"];
  const params: string[] = [HEALTH_PROBE_USERNAME];

  if (input.q) {
    conditions.push("username LIKE ? ESCAPE '!'");
    params.push(`%${escapeLike(input.q)}%`);
  }
  if (input.reply) {
    conditions.push("reply = ?");
    params.push(input.reply);
  }
  const interval = RANGE_INTERVALS[input.range ?? "24h"];
  if (interval) {
    conditions.push(`authdate >= NOW() - INTERVAL ${interval}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${AUTH_LOG_TABLE} ${where}`,
    params,
  );
  const total = Number(totalRows[0]?.total ?? 0);

  // radpostauth.pass is never selected or returned.
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, username, reply, authdate, class
       FROM ${AUTH_LOG_TABLE}
       ${where}
      ORDER BY authdate DESC, id DESC
      LIMIT ? OFFSET ?`,
    [...params, input.pageSize, offset],
  );

  return {
    items: rows.map(mapEntry),
    total,
    page: input.page,
    pageSize: input.pageSize,
  };
}
