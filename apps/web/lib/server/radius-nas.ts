import type { ResultSetHeader, RowDataPacket } from "mysql2";

import type { RadiusNas, RadiusNasResponse } from "../types";
import { HttpError } from "./http";
import { getPool, radiusTable } from "./mariadb";

const NAS_TABLE = radiusTable("nas");

// ops-agent's local /health/radius probe uses this row. It is an internal
// client, not a NAS: hide it from the NAS page and refuse edits/deletes.
const HEALTH_PROBE_NASNAME = "127.0.0.1";
const HEALTH_PROBE_SHORTNAME = "audit-health";

function isHealthProbeNas(nasname: string, shortname: string): boolean {
  return (
    nasname === HEALTH_PROBE_NASNAME && shortname === HEALTH_PROBE_SHORTNAME
  );
}

// secret is intentionally never selected; only whether one is configured.
const NAS_COLUMNS = `
  id,
  nasname,
  shortname,
  type,
  ports,
  (secret IS NOT NULL AND secret <> '') AS hasSecret,
  server,
  community,
  description`;

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

function mapNasRow(row: RowDataPacket): RadiusNas {
  return {
    id: Number(row.id),
    nasname: String(row.nasname ?? ""),
    shortname: String(row.shortname ?? ""),
    type: String(row.type ?? "other"),
    ports:
      row.ports === null || row.ports === undefined ? null : Number(row.ports),
    hasSecret: Number(row.hasSecret) === 1,
    server: String(row.server ?? ""),
    community: String(row.community ?? ""),
    description: String(row.description ?? ""),
  };
}

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: string }).code === "ER_DUP_ENTRY";
}

export async function listRadiusNas(
  q: string | undefined,
  page: number,
  pageSize: number,
): Promise<RadiusNasResponse> {
  const pool = getPool();
  const like = `%${escapeLike(q ?? "")}%`;
  const offset = (page - 1) * pageSize;
  const where = `(nasname LIKE ? ESCAPE '!' OR shortname LIKE ? ESCAPE '!' OR description LIKE ? ESCAPE '!')
    AND NOT (nasname = ? AND shortname = ?)`;

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${NAS_TABLE} WHERE ${where}`,
    [like, like, like, HEALTH_PROBE_NASNAME, HEALTH_PROBE_SHORTNAME],
  );
  const total = Number(totalRows[0]?.total ?? 0);

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${NAS_COLUMNS}
       FROM ${NAS_TABLE}
      WHERE ${where}
      ORDER BY nasname ASC, id ASC
      LIMIT ? OFFSET ?`,
    [
      like,
      like,
      like,
      HEALTH_PROBE_NASNAME,
      HEALTH_PROBE_SHORTNAME,
      pageSize,
      offset,
    ],
  );

  return {
    items: rows.map(mapNasRow),
    total,
    page,
    pageSize,
  };
}

export async function getRadiusNas(id: number): Promise<RadiusNas | null> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT ${NAS_COLUMNS}
       FROM ${NAS_TABLE}
      WHERE id = ?
      LIMIT 1`,
    [id],
  );
  const row = rows[0];
  return row ? mapNasRow(row) : null;
}

export interface CreateRadiusNasInput {
  nasname: string;
  shortname?: string;
  type?: string;
  ports?: number | null;
  secret: string;
  server?: string;
  community?: string;
  description?: string;
}

export async function createRadiusNas(
  input: CreateRadiusNasInput,
): Promise<number> {
  try {
    const [result] = await getPool().execute<ResultSetHeader>(
      `INSERT INTO ${NAS_TABLE}
         (nasname, shortname, type, ports, secret, server, community, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.nasname,
        input.shortname ?? "",
        input.type ?? "other",
        input.ports ?? null,
        input.secret,
        input.server ?? "",
        input.community ?? "",
        input.description ?? "",
      ],
    );
    return Number(result.insertId);
  } catch (error) {
    if (isDuplicateEntry(error)) {
      throw new HttpError(409, "该 NAS 地址已存在");
    }
    throw error;
  }
}

export interface UpdateRadiusNasInput {
  nasname?: string;
  shortname?: string;
  type?: string;
  ports?: number | null;
  secret?: string;
  server?: string;
  community?: string;
  description?: string;
}

export async function updateRadiusNas(
  id: number,
  input: UpdateRadiusNasInput,
): Promise<void> {
  const pool = getPool();
  const [existing] = await pool.query<RowDataPacket[]>(
    `SELECT id, nasname, shortname FROM ${NAS_TABLE} WHERE id = ? LIMIT 1`,
    [id],
  );
  if (existing.length === 0) {
    throw new HttpError(404, "NAS 客户端不存在");
  }
  if (
    isHealthProbeNas(
      String(existing[0].nasname ?? ""),
      String(existing[0].shortname ?? ""),
    )
  ) {
    throw new HttpError(400, "系统健康探测客户端不可修改");
  }

  const assignments: string[] = [];
  const params: Array<string | number | null> = [];

  if (input.nasname !== undefined) {
    assignments.push("nasname = ?");
    params.push(input.nasname);
  }
  if (input.shortname !== undefined) {
    assignments.push("shortname = ?");
    params.push(input.shortname);
  }
  if (input.type !== undefined) {
    assignments.push("type = ?");
    params.push(input.type);
  }
  if (input.ports !== undefined) {
    assignments.push("ports = ?");
    params.push(input.ports);
  }
  // An empty secret means "keep the current one".
  if (input.secret !== undefined && input.secret !== "") {
    assignments.push("secret = ?");
    params.push(input.secret);
  }
  if (input.server !== undefined) {
    assignments.push("server = ?");
    params.push(input.server);
  }
  if (input.community !== undefined) {
    assignments.push("community = ?");
    params.push(input.community);
  }
  if (input.description !== undefined) {
    assignments.push("description = ?");
    params.push(input.description);
  }

  if (assignments.length === 0) return;

  params.push(id);
  try {
    await pool.execute(
      `UPDATE ${NAS_TABLE} SET ${assignments.join(", ")} WHERE id = ?`,
      params,
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      throw new HttpError(409, "该 NAS 地址已存在");
    }
    throw error;
  }
}

export async function deleteRadiusNas(id: number): Promise<RadiusNas> {
  const existing = await getRadiusNas(id);
  if (!existing) {
    throw new HttpError(404, "NAS 客户端不存在");
  }
  if (isHealthProbeNas(existing.nasname, existing.shortname)) {
    throw new HttpError(400, "系统健康探测客户端不可删除");
  }

  const [result] = await getPool().execute<ResultSetHeader>(
    `DELETE FROM ${NAS_TABLE} WHERE id = ?`,
    [id],
  );
  if (result.affectedRows === 0) {
    throw new HttpError(404, "NAS 客户端不存在");
  }
  return existing;
}
