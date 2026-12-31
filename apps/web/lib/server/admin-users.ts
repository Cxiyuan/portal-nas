import { hash } from "bcryptjs";
import type { RowDataPacket } from "mysql2";
import type { PoolConnection } from "mysql2/promise";

import { passwordPolicyErrors } from "../password-policy";
import type { Role } from "../types";
import { adminGuardViolation } from "./admin-user-rules";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";

export interface AdminUserItem {
  username: string;
  role: Role;
  enabled: boolean;
  mfaEnabled: boolean;
  mfaPending: boolean;
  createdAt: string;
  updatedAt: string;
  self: boolean;
}

export interface AdminUsersResponse {
  items: AdminUserItem[];
  total: number;
  page: number;
  pageSize: number;
}

interface AdminTargetRow extends RowDataPacket {
  id: number | string;
  username: string;
  role: Role;
  enabled: number;
  totp_secret: string | null;
  totp_enabled: number;
  has_recovery: number;
}

const ADMIN_GUARD_LOCK = "audit_ui_admin_user_guard";
const BCRYPT_ROUNDS = 10;

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, (char) => `!${char}`);
}

function sameUsername(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * Serialize console-account mutations so two admins cannot concurrently
 * remove the last enabled admin (each transaction would otherwise see two).
 */
async function withAdminGuard<T>(
  work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  const connection = await getPool().getConnection();
  let locked = false;
  try {
    const [lockRows] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(?, 5) AS locked",
      [ADMIN_GUARD_LOCK],
    );
    if (Number(lockRows[0]?.locked) !== 1) {
      throw new HttpError(409, "账号管理正忙，请稍后重试");
    }
    locked = true;

    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (locked) {
      try {
        await connection.rollback();
      } catch {
        // Keep the original error.
      }
    }
    throw error;
  } finally {
    let lockReleased = true;
    if (locked) {
      try {
        await connection.query("SELECT RELEASE_LOCK(?)", [ADMIN_GUARD_LOCK]);
      } catch {
        // Pooled connections are reused; if RELEASE_LOCK cannot be confirmed,
        // destroy the connection so MariaDB releases the advisory lock instead
        // of leaving it held by a pooled session.
        lockReleased = false;
      }
    }
    if (lockReleased) {
      connection.release();
    } else {
      connection.destroy();
    }
  }
}

async function lockTarget(
  connection: PoolConnection,
  username: string,
): Promise<AdminTargetRow> {
  const [rows] = await connection.query<AdminTargetRow[]>(
    `SELECT id, username, role, enabled, totp_secret, totp_enabled,
            (mfa_recovery_hashes IS NOT NULL) AS has_recovery
       FROM ${uiTable("users")}
      WHERE username = ?
      LIMIT 1
        FOR UPDATE`,
    [username],
  );
  const row = rows[0];
  if (!row) {
    throw new HttpError(404, "账号不存在");
  }
  return row;
}

async function countOtherEnabledAdmins(
  connection: PoolConnection,
  excludeId: number,
): Promise<number> {
  const [rows] = await connection.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
       FROM ${uiTable("users")}
      WHERE role = 'admin' AND enabled = 1 AND id <> ?`,
    [excludeId],
  );
  return Number(rows[0]?.total ?? 0);
}

export async function listAdminUsers(
  currentUsername: string,
  q: string | undefined,
  page: number,
  pageSize: number,
): Promise<AdminUsersResponse> {
  const pool = getPool();
  const like = `%${escapeLike(q ?? "")}%`;
  const offset = (page - 1) * pageSize;

  const [totalRows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
       FROM ${uiTable("users")}
      WHERE username LIKE ? ESCAPE '!'`,
    [like],
  );

  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT username, role, enabled, totp_enabled,
            (totp_secret IS NOT NULL) AS has_secret,
            (mfa_recovery_hashes IS NOT NULL) AS has_recovery,
            created_at, updated_at
       FROM ${uiTable("users")}
      WHERE username LIKE ? ESCAPE '!'
      ORDER BY username ASC
      LIMIT ? OFFSET ?`,
    [like, pageSize, offset],
  );

  return {
    items: rows.map((row) => {
      const username = String(row.username);
      const mfaEnabled = Number(row.totp_enabled ?? 0) === 1;
      const hasSecret = Number(row.has_secret ?? 0) === 1;
      const hasRecovery = Number(row.has_recovery ?? 0) === 1;
      return {
        username,
        role: row.role === "admin" ? "admin" : "auditor",
        enabled: Number(row.enabled ?? 0) === 1,
        mfaEnabled,
        mfaPending: !mfaEnabled && (hasSecret || hasRecovery),
        createdAt: String(row.created_at ?? ""),
        updatedAt: String(row.updated_at ?? ""),
        self: sameUsername(username, currentUsername),
      };
    }),
    total: Number(totalRows[0]?.total ?? 0),
    page,
    pageSize,
  };
}

export async function createAdminUser(input: {
  username: string;
  password: string;
  role: Role;
}): Promise<{ username: string }> {
  const username = input.username.trim();
  const policyErrors = passwordPolicyErrors(input.password, username);
  if (policyErrors.length > 0) {
    throw new HttpError(400, "密码不符合安全要求", policyErrors);
  }

  const passwordHash = await hash(input.password, BCRYPT_ROUNDS);

  return withAdminGuard(async (connection) => {
    const [existing] = await connection.query<RowDataPacket[]>(
      `SELECT id FROM ${uiTable("users")} WHERE username = ? LIMIT 1`,
      [username],
    );
    if (existing[0]) {
      throw new HttpError(409, "用户名已存在");
    }

    try {
      await connection.execute(
        `INSERT INTO ${uiTable("users")} (username, password_hash, role, enabled)
         VALUES (?, ?, ?, 1)`,
        [username, passwordHash, input.role],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "ER_DUP_ENTRY") {
        throw new HttpError(409, "用户名已存在");
      }
      throw error;
    }
    return { username };
  });
}

export async function updateAdminUserRole(
  actor: string,
  username: string,
  role: Role,
): Promise<{
  username: string;
  previousRole: Role;
  sessionInvalidated: boolean;
}> {
  return withAdminGuard(async (connection) => {
    const target = await lockTarget(connection, username);
    const previousRole: Role = target.role === "admin" ? "admin" : "auditor";
    if (previousRole === role) {
      throw new HttpError(409, "角色未变化");
    }

    const otherEnabledAdmins = await countOtherEnabledAdmins(
      connection,
      Number(target.id),
    );
    const violation = adminGuardViolation(
      {
        role: previousRole,
        enabled: Number(target.enabled) === 1,
        otherEnabledAdmins,
      },
      { role },
    );
    if (violation) {
      throw new HttpError(409, violation);
    }

    await connection.execute(
      `UPDATE ${uiTable("users")} SET role = ? WHERE id = ?`,
      [role, target.id],
    );

    return {
      username: String(target.username),
      previousRole,
      sessionInvalidated:
        sameUsername(actor, target.username) && role !== "admin",
    };
  });
}

export async function setAdminUserEnabled(
  actor: string,
  username: string,
  enabled: boolean,
): Promise<{
  username: string;
  previousEnabled: boolean;
  sessionInvalidated: boolean;
}> {
  return withAdminGuard(async (connection) => {
    const target = await lockTarget(connection, username);
    const previousEnabled = Number(target.enabled) === 1;
    if (previousEnabled === enabled) {
      throw new HttpError(409, enabled ? "账号已启用" : "账号已禁用");
    }

    const otherEnabledAdmins = await countOtherEnabledAdmins(
      connection,
      Number(target.id),
    );
    const violation = adminGuardViolation(
      {
        role: target.role === "admin" ? "admin" : "auditor",
        enabled: previousEnabled,
        otherEnabledAdmins,
      },
      { enabled },
    );
    if (violation) {
      throw new HttpError(409, violation);
    }

    await connection.execute(
      `UPDATE ${uiTable("users")} SET enabled = ? WHERE id = ?`,
      [enabled ? 1 : 0, target.id],
    );

    return {
      username: String(target.username),
      previousEnabled,
      sessionInvalidated: !enabled && sameUsername(actor, target.username),
    };
  });
}

export async function resetAdminUserPassword(
  actor: string,
  username: string,
  password: string,
): Promise<{ username: string }> {
  return withAdminGuard(async (connection) => {
    const target = await lockTarget(connection, username);
    const canonical = String(target.username);
    if (sameUsername(actor, canonical)) {
      throw new HttpError(400, "请使用“修改密码”更新当前账号密码");
    }

    const policyErrors = passwordPolicyErrors(password, canonical);
    if (policyErrors.length > 0) {
      throw new HttpError(400, "密码不符合安全要求", policyErrors);
    }

    const passwordHash = await hash(password, BCRYPT_ROUNDS);
    await connection.execute(
      `UPDATE ${uiTable("users")} SET password_hash = ? WHERE id = ?`,
      [passwordHash, target.id],
    );
    return { username: canonical };
  });
}

export async function resetAdminUserMfa(
  actor: string,
  username: string,
): Promise<{
  username: string;
  wasEnabled: boolean;
  hadPendingSetup: boolean;
}> {
  return withAdminGuard(async (connection) => {
    const target = await lockTarget(connection, username);
    const canonical = String(target.username);
    if (sameUsername(actor, canonical)) {
      throw new HttpError(400, "请使用“安全设置”自助关闭两步验证");
    }

    const wasEnabled = Number(target.totp_enabled) === 1;
    const hadPendingSetup =
      !wasEnabled &&
      (Boolean(target.totp_secret) || Number(target.has_recovery) === 1);
    if (!wasEnabled && !hadPendingSetup) {
      throw new HttpError(409, "该账号未启用两步验证");
    }

    await connection.execute(
      `UPDATE ${uiTable("users")}
          SET totp_secret = NULL,
              totp_enabled = 0,
              mfa_recovery_hashes = NULL,
              mfa_last_step = NULL
        WHERE id = ?`,
      [target.id],
    );

    return { username: canonical, wasEnabled, hadPendingSetup };
  });
}
