import { timingSafeEqual } from "node:crypto";

import { compare, hash } from "bcryptjs";
import type { ResultSetHeader, RowDataPacket } from "mysql2";
import { cookies } from "next/headers";

import {
  MFA_CHALLENGE_MAX_AGE_SECONDS,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  verifySessionToken,
} from "../jwt";
import {
  isDefaultPassword,
  passwordPolicyErrors,
} from "../password-policy";
import type { Role, SessionUser } from "../types";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";

interface UserRow {
  username: string;
  password_hash: string;
  role: Role;
  enabled: number;
  totp_secret: string | null;
  totp_enabled: number;
}

export { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS };

export const getSession = async (): Promise<SessionUser | null> => {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await verifySessionToken(token);
  if (!session) return null;

  // The JWT only proves that a session was issued; account state is read from
  // MariaDB on every authenticated request so disabling an account or
  // changing its role takes effect immediately instead of at token expiry.
  // The middleware cannot query the DB, but layouts and every API do this.
  const row = await findSessionUser(session.username);
  if (!row || !row.enabled) return null;

  return {
    username: row.username,
    role: row.role,
    ...(session.mustChangePassword ? { mustChangePassword: true } : {}),
  };
};

export interface RequireSessionOptions {
  /**
   * The change-password endpoint itself must stay reachable for a session
   * that is still using the bootstrap default password.
   */
  allowMustChangePassword?: boolean;
}

export async function requireSession(
  options: RequireSessionOptions = {},
): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }
  if (session.mustChangePassword && !options.allowMustChangePassword) {
    throw new HttpError(403, "请先修改默认密码后再继续操作", [
      "当前账号仍在使用默认密码，请前往“修改密码”页面设置新密码",
    ]);
  }
  return session;
}

export async function requireAdminSession(): Promise<SessionUser> {
  const session = await requireSession();
  if (session.role !== "admin") {
    throw new HttpError(403, "需要管理员权限");
  }
  return session;
}

function constantTimeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

async function findSessionUser(
  username: string,
): Promise<{ username: string; role: Role; enabled: number } | null> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT username, role, enabled
       FROM ${uiTable("users")}
      WHERE username = ?
      LIMIT 1`,
    [username],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    username: String(row.username),
    role: row.role === "admin" ? "admin" : "auditor",
    enabled: Number(row.enabled),
  };
}

async function findUser(username: string): Promise<UserRow | null> {
  const pool = getPool();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT username, password_hash, role, enabled,
            totp_secret, totp_enabled
       FROM ${uiTable("users")}
      WHERE username = ?
      LIMIT 1`,
    [username],
  );

  const row = rows[0];
  if (!row) return null;

  return {
    username: String(row.username),
    password_hash: String(row.password_hash),
    role: row.role === "admin" ? "admin" : "auditor",
    enabled: Number(row.enabled),
    totp_secret: row.totp_secret === null ? null : String(row.totp_secret),
    totp_enabled: Number(row.totp_enabled ?? 0),
  };
}

async function seedAdminIfTableEmpty(
  username: string,
  password: string,
): Promise<void> {
  const pool = getPool();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total FROM ${uiTable("users")}`,
  );
  if (Number(rows[0]?.total ?? 0) > 0) {
    return;
  }

  const adminUser = process.env.ADMIN_USER?.trim();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminUser || !adminPassword) {
    throw new HttpError(
      503,
      "系统尚未初始化，请配置 ADMIN_USER 与 ADMIN_PASSWORD",
    );
  }

  if (
    !constantTimeEqual(username, adminUser) ||
    !constantTimeEqual(password, adminPassword)
  ) {
    return;
  }

  const passwordHash = await hash(adminPassword, 10);
  try {
    await pool.execute(
      `INSERT INTO ${uiTable("users")} (username, password_hash, role, enabled)
       VALUES (?, ?, 'admin', 1)`,
      [adminUser, passwordHash],
    );
  } catch (error) {
    if ((error as { code?: string }).code !== "ER_DUP_ENTRY") {
      throw error;
    }
  }
}

export interface AuthenticateResult {
  user: SessionUser;
  mfaEnabled: boolean;
  /** False when totp_enabled is set but the encrypted secret is missing. */
  mfaConfigured: boolean;
}

export async function authenticate(
  username: string,
  password: string,
): Promise<AuthenticateResult> {
  let user = await findUser(username);

  if (!user) {
    await seedAdminIfTableEmpty(username, password);
    user = await findUser(username);
  }

  if (!user || !user.enabled) {
    throw new HttpError(401, "用户名或密码错误");
  }

  const valid = await compare(password, user.password_hash);
  if (!valid) {
    throw new HttpError(401, "用户名或密码错误");
  }

  // The DB row is authoritative, but existing deployments can have an admin
  // row seeded from the sample env with admin123 and no extra column. Flag it
  // whenever the password just used is the documented bootstrap default.
  const mustChangePassword = isDefaultPassword(password);

  return {
    user: {
      username: user.username,
      role: user.role,
      ...(mustChangePassword ? { mustChangePassword: true } : {}),
    },
    mfaEnabled: user.totp_enabled === 1,
    mfaConfigured: Boolean(user.totp_secret),
  };
}

/**
 * Rotate a user's password. The caller must already hold an authenticated
 * session for `username`; this function re-checks the current password so a
 * stolen cookie alone cannot change it.
 */
export async function changePassword(
  username: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const user = await findUser(username);
  if (!user || !user.enabled) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }

  const currentValid = await compare(currentPassword, user.password_hash);
  if (!currentValid) {
    throw new HttpError(400, "当前密码不正确");
  }

  if (currentPassword === newPassword) {
    throw new HttpError(400, "新密码不能与当前密码相同");
  }

  const policyErrors = passwordPolicyErrors(newPassword, user.username);
  if (policyErrors.length > 0) {
    throw new HttpError(400, "新密码不符合安全要求", policyErrors);
  }

  const nextHash = await hash(newPassword, 10);
  // Compare-and-swap on the old hash: if another session rotated the password
  // between our read and write, fail instead of silently clobbering it.
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE ${uiTable("users")}
        SET password_hash = ?
      WHERE username = ?
        AND password_hash = ?`,
    [nextHash, user.username, user.password_hash],
  );
  if (result.affectedRows !== 1) {
    throw new HttpError(409, "密码已被其他会话修改，请重新登录");
  }
}

export function sessionCookieOptions() {
  const explicit = process.env.SESSION_COOKIE_SECURE;
  const url = process.env.NEXTAUTH_URL ?? process.env.AUTH_URL;
  const secure =
    explicit !== undefined
      ? explicit === "true"
      : Boolean(url?.startsWith("https://"));

  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  };
}

export function expiredCookieOptions() {
  return { ...sessionCookieOptions(), maxAge: 0 };
}

/**
 * The MFA challenge cookie is intentionally short-lived and separate from the
 * session cookie. It is HttpOnly + same-site and only proves the password
 * step; it is never accepted as a session token.
 */
export function mfaChallengeCookieOptions() {
  return { ...sessionCookieOptions(), maxAge: MFA_CHALLENGE_MAX_AGE_SECONDS };
}

export function expiredMfaChallengeCookieOptions() {
  return { ...sessionCookieOptions(), maxAge: 0 };
}
