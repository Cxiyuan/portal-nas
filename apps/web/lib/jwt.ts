import { SignJWT, jwtVerify } from "jose";

import type { Role, SessionUser } from "./types";

export const SESSION_COOKIE = "audit_session";
export const SESSION_MAX_AGE_SECONDS = 8 * 60 * 60;
export const MFA_CHALLENGE_COOKIE = "audit_mfa";
export const MFA_CHALLENGE_MAX_AGE_SECONDS = 5 * 60;
const JWT_ISSUER = "audit-web";
const JWT_AUDIENCE = "audit-web";
const MFA_AUDIENCE = "audit-web-mfa";

function secretKey(): Uint8Array {
  const secret = process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET;
  if (!secret) {
    throw new Error("AUTH_SECRET is not configured");
  }
  return new TextEncoder().encode(secret);
}

export async function signSessionToken(user: SessionUser): Promise<string> {
  return new SignJWT({
    role: user.role,
    // Legacy tokens issued before this claim existed are treated as
    // "no forced change"; they expire within SESSION_MAX_AGE_SECONDS.
    must_change_password: user.mustChangePassword === true,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(user.username)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .sign(secretKey());
}

export async function verifySessionToken(
  token: string,
): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });

    if (!payload.sub) return null;

    const role: Role | null =
      payload.role === "admin"
        ? "admin"
        : payload.role === "auditor"
          ? "auditor"
          : null;

    if (!role) return null;

    return {
      username: payload.sub,
      role,
      ...(payload.must_change_password === true
        ? { mustChangePassword: true }
        : {}),
    };
  } catch {
    return null;
  }
}

export interface MfaChallenge {
  username: string;
  mustChangePassword: boolean;
}

/**
 * Short-lived proof that the password step succeeded and the account still
 * needs a second factor. It is deliberately a different audience from the
 * session token so one can never be replayed as the other, and it contains no
 * TOTP secret.
 */
export async function signMfaChallengeToken(
  challenge: MfaChallenge,
): Promise<string> {
  return new SignJWT({
    purpose: "mfa",
    must_change_password: challenge.mustChangePassword,
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(challenge.username)
    .setIssuedAt()
    .setExpirationTime(
      Math.floor(Date.now() / 1000) + MFA_CHALLENGE_MAX_AGE_SECONDS,
    )
    .setIssuer(JWT_ISSUER)
    .setAudience(MFA_AUDIENCE)
    .sign(secretKey());
}

export async function verifyMfaChallengeToken(
  token: string,
): Promise<MfaChallenge | null> {
  try {
    const { payload } = await jwtVerify(token, secretKey(), {
      algorithms: ["HS256"],
      issuer: JWT_ISSUER,
      audience: MFA_AUDIENCE,
    });
    if (payload.purpose !== "mfa" || !payload.sub) return null;
    return {
      username: payload.sub,
      mustChangePassword: payload.must_change_password === true,
    };
  } catch {
    return null;
  }
}
