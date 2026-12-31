import type { ResultSetHeader, RowDataPacket } from "mysql2";

import type { AssetDeviceType } from "../asset-meta";
import { normalizeMac } from "../mac";
import type { Asset, AssetsResponse } from "../types";
import type { AssetCsvRow } from "./asset-csv";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";

const ASSET_TABLE = uiTable("assets");

const ASSET_COLUMNS = `
  mac,
  asset_id,
  owner,
  department,
  device_type,
  description,
  updated_at`;

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

function toDeviceType(value: unknown): AssetDeviceType {
  return value === "printer" ? "printer" : "other";
}

function mapAssetRow(row: RowDataPacket): Asset {
  return {
    mac: String(row.mac ?? ""),
    assetId: String(row.asset_id ?? ""),
    owner: String(row.owner ?? ""),
    department: String(row.department ?? ""),
    deviceType: toDeviceType(row.device_type),
    description: String(row.description ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

function isDuplicateEntry(error: unknown): boolean {
  return (error as { code?: string }).code === "ER_DUP_ENTRY";
}

export async function listAssets(
  q: string | undefined,
  page: number,
  pageSize: number,
): Promise<AssetsResponse> {
  const pool = getPool();
  const like = `%${escapeLike(q ?? "")}%`;
  const offset = (page - 1) * pageSize;

  const clauses = [
    "mac LIKE ? ESCAPE '!'",
    "asset_id LIKE ? ESCAPE '!'",
    "owner LIKE ? ESCAPE '!'",
    "department LIKE ? ESCAPE '!'",
  ];
  const params: string[] = [like, like, like, like];

  // A full MAC pasted in any accepted format should also match the stored
  // normalized value even when the user did not type colons.
  const normalized = q ? normalizeMac(q) : null;
  if (normalized) {
    clauses.push("mac = ?");
    params.push(normalized);
  }
  const where = `(${clauses.join(" OR ")})`;

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${ASSET_TABLE} WHERE ${where}`,
    params,
  );
  const total = Number(totalRows[0]?.total ?? 0);

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${ASSET_COLUMNS}
       FROM ${ASSET_TABLE}
      WHERE ${where}
      ORDER BY updated_at DESC, mac ASC
      LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );

  return {
    items: rows.map(mapAssetRow),
    total,
    page,
    pageSize,
  };
}

export async function getAsset(mac: string): Promise<Asset | null> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT ${ASSET_COLUMNS} FROM ${ASSET_TABLE} WHERE mac = ? LIMIT 1`,
    [mac],
  );
  const row = rows[0];
  return row ? mapAssetRow(row) : null;
}

export async function listAssetsForExport(limit: number): Promise<Asset[]> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT ${ASSET_COLUMNS}
       FROM ${ASSET_TABLE}
      ORDER BY mac ASC
      LIMIT ?`,
    [limit],
  );
  return rows.map(mapAssetRow);
}

export async function listPrinterMacs(limit: number): Promise<string[]> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT mac
       FROM ${ASSET_TABLE}
      WHERE device_type = 'printer'
      ORDER BY mac ASC
      LIMIT ?`,
    [limit],
  );
  return rows.map((row) => String(row.mac ?? ""));
}

export interface CreateAssetInput {
  mac: string;
  assetId: string;
  owner?: string;
  department?: string;
  deviceType: AssetDeviceType;
  description?: string;
}

export async function createAsset(input: CreateAssetInput): Promise<Asset> {
  try {
    await getPool().execute<ResultSetHeader>(
      `INSERT INTO ${ASSET_TABLE}
         (mac, asset_id, owner, department, device_type, description)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        input.mac,
        input.assetId,
        input.owner ?? null,
        input.department ?? null,
        input.deviceType,
        input.description ?? null,
      ],
    );
  } catch (error) {
    if (isDuplicateEntry(error)) {
      throw new HttpError(409, "该 MAC 已存在于资产台账");
    }
    throw error;
  }

  const created = await getAsset(input.mac);
  if (!created) {
    throw new HttpError(500, "资产创建后读取失败");
  }
  return created;
}

export interface UpdateAssetInput {
  assetId?: string;
  owner?: string;
  department?: string;
  deviceType?: AssetDeviceType;
  description?: string;
}

export async function updateAsset(
  mac: string,
  input: UpdateAssetInput,
): Promise<Asset> {
  const existing = await getAsset(mac);
  if (!existing) {
    throw new HttpError(404, "资产不存在");
  }

  const assignments: string[] = [];
  const params: Array<string | null> = [];

  if (input.assetId !== undefined) {
    assignments.push("asset_id = ?");
    params.push(input.assetId);
  }
  if (input.owner !== undefined) {
    assignments.push("owner = ?");
    params.push(input.owner === "" ? null : input.owner);
  }
  if (input.department !== undefined) {
    assignments.push("department = ?");
    params.push(input.department === "" ? null : input.department);
  }
  if (input.deviceType !== undefined) {
    assignments.push("device_type = ?");
    params.push(input.deviceType);
  }
  if (input.description !== undefined) {
    assignments.push("description = ?");
    params.push(input.description === "" ? null : input.description);
  }

  if (assignments.length === 0) return existing;

  params.push(mac);
  await getPool().execute(
    `UPDATE ${ASSET_TABLE} SET ${assignments.join(", ")} WHERE mac = ?`,
    params,
  );

  const updated = await getAsset(mac);
  if (!updated) {
    throw new HttpError(404, "资产不存在");
  }
  return updated;
}

export async function deleteAsset(mac: string): Promise<Asset> {
  const existing = await getAsset(mac);
  if (!existing) {
    throw new HttpError(404, "资产不存在");
  }

  const [result] = await getPool().execute<ResultSetHeader>(
    `DELETE FROM ${ASSET_TABLE} WHERE mac = ?`,
    [mac],
  );
  if (result.affectedRows === 0) {
    throw new HttpError(404, "资产不存在");
  }
  return existing;
}

export interface AssetImportResult {
  created: number;
  updated: number;
}

export async function importAssets(
  rows: AssetCsvRow[],
): Promise<AssetImportResult> {
  const pool = getPool();
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const existing = new Set<string>();
    for (let index = 0; index < rows.length; index += 500) {
      const macs = rows.slice(index, index + 500).map((row) => row.mac);
      const [macRows] = await connection.query<RowDataPacket[]>(
        `SELECT mac FROM ${ASSET_TABLE} WHERE mac IN (?)`,
        [macs],
      );
      for (const row of macRows) {
        existing.add(String(row.mac));
      }
    }

    for (let index = 0; index < rows.length; index += 200) {
      const values = rows
        .slice(index, index + 200)
        .map((row) => [
          row.mac,
          row.assetId,
          row.owner,
          row.department,
          row.deviceType,
          row.description,
        ]);
      await connection.query(
        `INSERT INTO ${ASSET_TABLE}
           (mac, asset_id, owner, department, device_type, description)
         VALUES ?
         ON DUPLICATE KEY UPDATE
           asset_id = VALUES(asset_id),
           owner = VALUES(owner),
           department = VALUES(department),
           device_type = VALUES(device_type),
           description = VALUES(description),
           updated_at = CURRENT_TIMESTAMP`,
        [values],
      );
    }

    await connection.commit();

    const updatedCount = rows.reduce(
      (sum, row) => sum + (existing.has(row.mac) ? 1 : 0),
      0,
    );
    return { created: rows.length - updatedCount, updated: updatedCount };
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // Keep the original error; a failing rollback must not mask it.
    }
    throw error;
  } finally {
    connection.release();
  }
}
