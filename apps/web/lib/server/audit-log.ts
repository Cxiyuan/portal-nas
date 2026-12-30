import type { RowDataPacket } from "mysql2";

import { getPool, uiTable } from "./mariadb";

export interface AuditLogItem {
  id: number;
  actor: string;
  action: string;
  detail: unknown;
  createdAt: string;
}

export interface AuditLogResponse {
  items: AuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
}

/**
 * Best-effort audit write.
 *
 * The mutation/authentication has already happened when callers invoke this,
 * so an audit insert failure must not turn a committed action into an HTTP
 * 500 (the client would retry and hit a duplicate/conflict). Failures are
 * logged as structured JSON for the container log and surfaced to the caller
 * as `false`; success responses can then add `X-Audit-Log: failed`.
 *
 * Trade-off: `audit_log` rows can be lost during a DB outage. Keep the audit
 * table on the same MariaDB instance and monitor the web container logs for
 * `[audit] write failed`.
 */
export async function writeAuditLog(
  actor: string,
  action: string,
  detail: Record<string, unknown> = {},
): Promise<boolean> {
  try {
    await getPool().execute(
      `INSERT INTO ${uiTable("audit_log")} (actor, action, detail)
       VALUES (?, ?, ?)`,
      [actor.slice(0, 128), action.slice(0, 128), JSON.stringify(detail)],
    );
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      "[audit] write failed; action continues without an audit row",
      JSON.stringify({
        actor: actor.slice(0, 128),
        action: action.slice(0, 128),
        at: new Date().toISOString(),
        error: message.slice(0, 500),
      }),
    );
    return false;
  }
}

/** Response headers for a successful mutation whose audit write failed. */
export function auditWarningHeaders(
  auditOk: boolean,
): Record<string, string> {
  return auditOk ? {} : { "X-Audit-Log": "failed" };
}

function parseDetail(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return value;
  if (Buffer.isBuffer(value)) {
    const text = value.toString("utf8");
    return text ? safeJson(text) : null;
  }
  if (typeof value !== "string" || value.length === 0) return null;
  return safeJson(value);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function listAuditLogs(
  page: number,
  pageSize: number,
): Promise<AuditLogResponse> {
  const pool = getPool();
  const offset = (page - 1) * pageSize;
  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${uiTable("audit_log")}`,
  );
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT id, actor, action, detail, created_at
       FROM ${uiTable("audit_log")}
      ORDER BY id DESC
      LIMIT ? OFFSET ?`,
    [pageSize, offset],
  );

  return {
    items: rows.map((row) => ({
      id: Number(row.id),
      actor: String(row.actor ?? ""),
      action: String(row.action ?? ""),
      detail: parseDetail(row.detail),
      createdAt: String(row.created_at ?? ""),
    })),
    total: Number(totalRows[0]?.total ?? 0),
    page,
    pageSize,
  };
}
