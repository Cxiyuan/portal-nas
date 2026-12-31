import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomInt,
} from "node:crypto";

import { compare, hash } from "bcryptjs";
import {
  generateSecret as otpGenerateSecret,
  generateSync as otpGenerate,
  generateURI as otpGenerateUri,
  verifySync as otpVerify,
} from "otplib";
import QRCode from "qrcode";

/**
 * Server-side TOTP / recovery-code primitives.
 *
 * RFC 6238 parameters are fixed: SHA-1, 30 s steps, 6 digits, +/-1 step of
 * clock skew. Secrets are 160-bit base32 (20 random bytes). This module has no
 * DB dependency so the algorithms can be verified by a standalone script.
 */

export const TOTP_STEP_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_WINDOW = 1;
export const TOTP_ISSUER = "办公网认证审计";
export const MFA_RECOVERY_CODE_COUNT = 8;

const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const RECOVERY_CODE_LENGTH = 10;
const RECOVERY_HASH_ROUNDS = 10;
const SECRET_ENCRYPTION_AAD = "audit-web:totp-secret:v1";
const SECRET_ENCRYPTION_PREFIX = "v1";

export interface TotpVerification {
  /** Absolute TOTP time step that matched (floor(epochMs / 30000) + delta). */
  step: number;
}

export function generateTotpSecret(): string {
  // 20 bytes = 160 bits as recommended by RFC 4226 (otplib v13 default too).
  return otpGenerateSecret({ length: 20 });
}

export function totpProvisioningUri(username: string, secret: string): string {
  return otpGenerateUri({
    issuer: TOTP_ISSUER,
    label: username,
    secret,
    algorithm: "sha1",
    digits: TOTP_DIGITS,
    period: TOTP_STEP_SECONDS,
  });
}

export async function totpQrDataUrl(otpauthUrl: string): Promise<string> {
  return QRCode.toDataURL(otpauthUrl, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 240,
    color: { dark: "#000000ff", light: "#ffffffff" },
  });
}

export function generateTotpCode(secret: string, nowMs = Date.now()): string {
  return otpGenerate({
    secret,
    algorithm: "sha1",
    digits: TOTP_DIGITS,
    period: TOTP_STEP_SECONDS,
    epoch: Math.floor(nowMs / 1000),
  });
}

/**
 * Verifies a 6-digit TOTP within the +/-1 step window and returns the exact
 * matched step. Callers must persist the step (mfa_last_step) to reject
 * replays; this function is intentionally stateless.
 */
export function verifyTotpCode(
  secret: string,
  token: string,
  nowMs = Date.now(),
): TotpVerification | null {
  const normalized = token.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) return null;

  const result = otpVerify({
    secret,
    token: normalized,
    algorithm: "sha1",
    digits: TOTP_DIGITS,
    period: TOTP_STEP_SECONDS,
    epoch: Math.floor(nowMs / 1000),
    epochTolerance: TOTP_WINDOW * TOTP_STEP_SECONDS,
  });
  if (!result.valid) return null;
  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  return { step: currentStep + result.delta };
}

export function isTotpCodeShape(value: string): boolean {
  return /^\d{6}$/.test(value.replace(/\s+/g, ""));
}

export function normalizeRecoveryCode(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isRecoveryCodeShape(value: string): boolean {
  return normalizeRecoveryCode(value).length === RECOVERY_CODE_LENGTH;
}

export function generateRecoveryCodes(
  count = MFA_RECOVERY_CODE_COUNT,
): string[] {
  const codes = new Set<string>();
  while (codes.size < count) {
    let raw = "";
    for (let i = 0; i < RECOVERY_CODE_LENGTH; i += 1) {
      raw += RECOVERY_ALPHABET[randomInt(0, RECOVERY_ALPHABET.length)];
    }
    codes.add(`${raw.slice(0, 5)}-${raw.slice(5)}`);
  }
  return [...codes];
}

export async function hashRecoveryCodes(codes: string[]): Promise<string[]> {
  return Promise.all(
    codes.map((code) =>
      hash(normalizeRecoveryCode(code), RECOVERY_HASH_ROUNDS),
    ),
  );
}

/**
 * Pure list-level consumption used by both login verification and tests.
 * Returns null when the code does not match any stored hash.
 */
export async function consumeRecoveryCodeFromList(
  hashes: string[],
  input: string,
): Promise<{ matchedIndex: number; remaining: string[] } | null> {
  if (!isRecoveryCodeShape(input)) return null;
  const normalized = normalizeRecoveryCode(input);

  for (let index = 0; index < hashes.length; index += 1) {
    const matched = await compare(normalized, hashes[index]);
    if (matched) {
      return {
        matchedIndex: index,
        remaining: hashes.filter((_, itemIndex) => itemIndex !== index),
      };
    }
  }
  return null;
}

export function isReplayedStep(
  lastStep: number | null,
  step: number,
): boolean {
  return lastStep !== null && step <= lastStep;
}

function secretEncryptionKey(): Buffer {
  // A dedicated key is preferred. Falling back to AUTH_SECRET keeps existing
  // deployments working; rotating either invalidates stored TOTP secrets, so
  // affected users need an admin MFA reset (documented in docs/CONFIG.md).
  const material =
    process.env.MFA_ENCRYPTION_KEY?.trim() ||
    process.env.AUTH_SECRET ||
    process.env.NEXTAUTH_SECRET;
  if (!material) {
    throw new Error("AUTH_SECRET or MFA_ENCRYPTION_KEY is not configured");
  }
  return createHash("sha256")
    .update("audit-web:totp-encryption:v1\0")
    .update(material)
    .digest();
}

export function encryptTotpSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretEncryptionKey(), iv);
  cipher.setAAD(Buffer.from(SECRET_ENCRYPTION_AAD, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    SECRET_ENCRYPTION_PREFIX,
    iv.toString("base64url"),
    tag.toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

export function decryptTotpSecret(value: string): string {
  const parts = value.split(".");
  if (parts.length !== 4 || parts[0] !== SECRET_ENCRYPTION_PREFIX) {
    throw new Error("MFA secret is not in a supported format");
  }
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ciphertext = Buffer.from(parts[3], "base64url");
    const decipher = createDecipheriv("aes-256-gcm", secretEncryptionKey(), iv);
    decipher.setAAD(Buffer.from(SECRET_ENCRYPTION_AAD, "utf8"));
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    const secret = plaintext.toString("utf8");
    if (!/^[A-Z2-7]+=*$/i.test(secret)) {
      throw new Error("MFA secret has an unexpected encoding");
    }
    return secret;
  } catch {
    // Do not leak whether the key or the ciphertext was wrong.
    throw new Error("MFA secret could not be decrypted");
  }
}
