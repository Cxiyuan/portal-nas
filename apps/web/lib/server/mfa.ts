import { compare } from "bcryptjs";
import type { ResultSetHeader, RowDataPacket } from "mysql2";

import type { Role, SessionUser } from "../types";
import { HttpError } from "./http";
import { getPool, uiTable } from "./mariadb";
import {
  consumeRecoveryCodeFromList,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCodes,
  isRecoveryCodeShape,
  isReplayedStep,
  isTotpCodeShape,
  totpProvisioningUri,
  totpQrDataUrl,
  verifyTotpCode,
} from "./totp";

export interface MfaStatus {
  enabled: boolean;
  setupPending: boolean;
  recoveryCodesRemaining: number;
  /** True when this account is the only enabled console admin. */
  lastAdmin: boolean;
}

export interface MfaSetup {
  secret: string;
  otpauthUrl: string;
  qrDataUrl: string;
}

export interface MfaLoginResult {
  user: SessionUser;
  method: "totp" | "recovery";
}

interface MfaUserRow extends RowDataPacket {
  id: number | string;
  username: string;
  password_hash: string;
  role: Role;
  enabled: number;
  totp_secret: string | null;
  totp_enabled: number;
  /**
   * mysql2 may return MariaDB JSON as a string/Buffer or, depending on the
   * server wire type and options, as an already-parsed array.
   */
  mfa_recovery_hashes: unknown;
  mfa_last_step: number | string | null;
}

function rawRecoveryHashes(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === "object") return JSON.stringify(value);
  return null;
}

function parseRecoveryHashes(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  const raw = rawRecoveryHashes(value);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function decryptSecretOrThrow(encrypted: string): string {
  try {
    return decryptTotpSecret(encrypted);
  } catch {
    throw new HttpError(
      500,
      "两步验证密钥无法解密，请联系管理员重置两步验证",
    );
  }
}

async function loadMfaUser(username: string): Promise<MfaUserRow | null> {
  const [rows] = await getPool().query<MfaUserRow[]>(
    `SELECT id, username, password_hash, role, enabled, totp_secret,
            totp_enabled, mfa_recovery_hashes, mfa_last_step
       FROM ${uiTable("users")}
      WHERE username = ?
      LIMIT 1`,
    [username],
  );
  return rows[0] ?? null;
}

async function isOnlyEnabledAdmin(row: MfaUserRow): Promise<boolean> {
  if (row.role !== "admin" || Number(row.enabled) !== 1) return false;
  const [rows] = await getPool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS total
       FROM ${uiTable("users")}
      WHERE role = 'admin' AND enabled = 1`,
  );
  return Number(rows[0]?.total ?? 0) <= 1;
}

export async function getMfaStatus(username: string): Promise<MfaStatus> {
  const row = await loadMfaUser(username);
  if (!row || Number(row.enabled) !== 1) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }
  const enabled = Number(row.totp_enabled) === 1;
  const recoveryHashes = parseRecoveryHashes(row.mfa_recovery_hashes);
  return {
    enabled,
    setupPending:
      !enabled && (Boolean(row.totp_secret) || recoveryHashes.length > 0),
    recoveryCodesRemaining: enabled ? recoveryHashes.length : 0,
    lastAdmin: await isOnlyEnabledAdmin(row),
  };
}

export async function startMfaSetup(
  username: string,
  currentPassword: string,
): Promise<MfaSetup> {
  const row = await loadMfaUser(username);
  if (!row || Number(row.enabled) !== 1) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }
  if (!(await compare(currentPassword, row.password_hash))) {
    throw new HttpError(400, "当前密码不正确");
  }
  if (Number(row.totp_enabled) === 1) {
    throw new HttpError(409, "两步验证已启用，请先关闭后再重新绑定");
  }

  const secret = generateTotpSecret();
  const encrypted = encryptTotpSecret(secret);
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE ${uiTable("users")}
        SET totp_secret = ?,
            totp_enabled = 0,
            mfa_recovery_hashes = NULL,
            mfa_last_step = NULL
      WHERE id = ? AND totp_enabled = 0`,
    [encrypted, row.id],
  );
  if (result.affectedRows !== 1) {
    throw new HttpError(409, "两步验证状态已变化，请刷新后重试");
  }

  const otpauthUrl = totpProvisioningUri(row.username, secret);
  return {
    secret,
    otpauthUrl,
    qrDataUrl: await totpQrDataUrl(otpauthUrl),
  };
}

export async function enableMfa(
  username: string,
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  const row = await loadMfaUser(username);
  if (!row || Number(row.enabled) !== 1) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }
  if (Number(row.totp_enabled) === 1) {
    throw new HttpError(409, "两步验证已启用");
  }
  if (!row.totp_secret) {
    throw new HttpError(409, "请先生成两步验证二维码");
  }

  const secret = decryptSecretOrThrow(row.totp_secret);
  const verification = verifyTotpCode(secret, code);
  if (!verification) {
    throw new HttpError(400, "验证码不正确或已过期");
  }

  const recoveryCodes = generateRecoveryCodes();
  const hashes = await hashRecoveryCodes(recoveryCodes);
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE ${uiTable("users")}
        SET totp_enabled = 1,
            mfa_last_step = ?,
            mfa_recovery_hashes = ?
      WHERE id = ? AND totp_enabled = 0 AND totp_secret = ?`,
    [verification.step, JSON.stringify(hashes), row.id, row.totp_secret],
  );
  if (result.affectedRows !== 1) {
    throw new HttpError(409, "绑定状态已变化，请重新生成二维码");
  }
  return { recoveryCodes };
}

async function consumeRecoveryCodeForUser(
  row: MfaUserRow,
  input: string,
): Promise<boolean> {
  const oldRaw = rawRecoveryHashes(row.mfa_recovery_hashes);
  if (!oldRaw) return false;
  const hashes = parseRecoveryHashes(row.mfa_recovery_hashes);
  const consumed = await consumeRecoveryCodeFromList(hashes, input);
  if (!consumed) return false;

  // Compare-and-swap on the JSON text: two concurrent logins cannot both
  // consume the same recovery code, and the loser must retry with another one.
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE ${uiTable("users")}
        SET mfa_recovery_hashes = ?, updated_at = updated_at
      WHERE id = ? AND totp_enabled = 1 AND mfa_recovery_hashes = ?`,
    [JSON.stringify(consumed.remaining), row.id, oldRaw],
  );
  return result.affectedRows === 1;
}

export async function disableMfa(
  username: string,
  currentPassword: string,
  code: string,
): Promise<{ viaRecovery: boolean }> {
  const row = await loadMfaUser(username);
  if (!row || Number(row.enabled) !== 1) {
    throw new HttpError(401, "登录已过期，请重新登录");
  }
  if (Number(row.totp_enabled) !== 1 || !row.totp_secret) {
    throw new HttpError(409, "两步验证未启用");
  }
  if (!(await compare(currentPassword, row.password_hash))) {
    throw new HttpError(400, "当前密码不正确");
  }

  let viaRecovery = false;
  if (isTotpCodeShape(code)) {
    const secret = decryptSecretOrThrow(row.totp_secret);
    const verification = verifyTotpCode(secret, code);
    if (!verification) {
      throw new HttpError(400, "验证码不正确或已过期");
    }
    const lastStep =
      row.mfa_last_step === null ? null : Number(row.mfa_last_step);
    if (isReplayedStep(lastStep, verification.step)) {
      throw new HttpError(400, "验证码已使用，请等待下一组验证码");
    }
  } else if (isRecoveryCodeShape(code)) {
    if (!(await consumeRecoveryCodeForUser(row, code))) {
      throw new HttpError(400, "恢复码无效或已被使用");
    }
    viaRecovery = true;
  } else {
    throw new HttpError(400, "验证码或恢复码无效");
  }

  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE ${uiTable("users")}
        SET totp_secret = NULL,
            totp_enabled = 0,
            mfa_recovery_hashes = NULL,
            mfa_last_step = NULL
      WHERE id = ? AND totp_enabled = 1`,
    [row.id],
  );
  if (result.affectedRows !== 1) {
    throw new HttpError(409, "两步验证状态已变化，请刷新后重试");
  }
  return { viaRecovery };
}

/**
 * Second login step. Callers must have a valid signed challenge cookie; this
 * function re-reads the user, verifies TOTP or a recovery code, and enforces
 * step replay protection.
 */
export async function verifyMfaLogin(
  username: string,
  code: string,
  mustChangePassword: boolean,
): Promise<MfaLoginResult> {
  const row = await loadMfaUser(username);
  if (
    !row ||
    Number(row.enabled) !== 1 ||
    Number(row.totp_enabled) !== 1 ||
    !row.totp_secret
  ) {
    throw new HttpError(401, "验证失败或登录已过期，请重新登录");
  }

  const normalized = code.trim();
  let method: "totp" | "recovery" = "totp";

  if (isTotpCodeShape(normalized)) {
    const secret = decryptSecretOrThrow(row.totp_secret);
    const verification = verifyTotpCode(secret, normalized);
    if (!verification) {
      throw new HttpError(401, "验证码无效或已过期");
    }
    const lastStep =
      row.mfa_last_step === null ? null : Number(row.mfa_last_step);
    if (isReplayedStep(lastStep, verification.step)) {
      throw new HttpError(401, "验证码已使用，请等待下一组验证码");
    }

    const [result] = await getPool().execute<ResultSetHeader>(
      `UPDATE ${uiTable("users")}
          SET mfa_last_step = ?, updated_at = updated_at
        WHERE id = ?
          AND totp_enabled = 1
          AND (mfa_last_step IS NULL OR mfa_last_step < ?)`,
      [verification.step, row.id, verification.step],
    );
    if (result.affectedRows !== 1) {
      throw new HttpError(401, "验证码已使用，请等待下一组验证码");
    }
  } else if (isRecoveryCodeShape(normalized)) {
    method = "recovery";
    if (!(await consumeRecoveryCodeForUser(row, normalized))) {
      throw new HttpError(401, "验证失败或登录已过期，请重新登录");
    }
  } else {
    throw new HttpError(401, "验证失败或登录已过期，请重新登录");
  }

  return {
    user: {
      username: row.username,
      role: row.role === "admin" ? "admin" : "auditor",
      ...(mustChangePassword ? { mustChangePassword: true } : {}),
    },
    method,
  };
}
