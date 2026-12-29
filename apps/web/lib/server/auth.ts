import { timingSafeEqual } from "node:crypto";

import { compare, hash } from "bcryptjs";
import type { RowDataPacket } from "mysql2";
import { cookies } from "next/headers";

import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  verifySessionToken,
} from "../jwt";
import type { Role, SessionUser } from "../types";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";

interface UserRow {
  username: string;
  password_hash: string;
  role: Role;
  enabled: number;
}

export { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS };

export const getSession = async (): Promise<SessionUser | null> => {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifySessionToken(token);
};

export async function requireSession(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    throw new HttpError(401, "登录已过期，请重新登录");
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

async function findUser(username: string): Promise<UserRow | null> {
  const pool = getPool();
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT username, password_hash, role, enabled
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

export async function authenticate(
  username: string,
  password: string,
): Promise<SessionUser> {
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

  return { username: user.username, role: user.role };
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
