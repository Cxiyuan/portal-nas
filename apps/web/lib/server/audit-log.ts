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

export async function writeAuditLog(
  actor: string,
  action: string,
  detail: Record<string, unknown> = {},
): Promise<void> {
  // Audit writes are part of the action, not a best-effort side channel.
  // A failure propagates to the route so the caller does not report success.
  await getPool().execute(
    `INSERT INTO ${uiTable("audit_log")} (actor, action, detail)
     VALUES (?, ?, ?)`,
    [actor.slice(0, 128), action.slice(0, 128), JSON.stringify(detail)],
  );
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
