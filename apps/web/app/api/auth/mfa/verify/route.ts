import { cookies } from "next/headers";
import { NextResponse, type NextRequest } from "next/server";

import {
  MFA_CHALLENGE_COOKIE,
  signSessionToken,
  verifyMfaChallengeToken,
} from "@/lib/jwt";
import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import {
  expiredMfaChallengeCookieOptions,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import { verifyMfaLogin, type MfaLoginResult } from "@/lib/server/mfa";
import {
  getClientIp,
  isKnownClientIp,
  isLoginRateLimited,
  MAX_GLOBAL_ATTEMPTS,
  MAX_IP_ATTEMPTS,
  MAX_MFA_ATTEMPTS,
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { mfaCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const { code } = mfaCodeSchema.parse(await readJson(request));

    const store = await cookies();
    const challengeToken = store.get(MFA_CHALLENGE_COOKIE)?.value;
    const challenge = challengeToken
      ? await verifyMfaChallengeToken(challengeToken)
      : null;

    const ip = getClientIp(request);
    const identity = challenge
      ? challenge.username.toLowerCase()
      : "__invalid__";
    const rateKey = `mfa|${ip}|${identity}`;
    const ipKey = isKnownClientIp(ip) ? `mfa-ip|${ip}` : null;
    const globalKey = "__global_mfa__";

    const noteFailure = () => {
      recordLoginFailure(rateKey);
      if (ipKey !== null) recordLoginFailure(ipKey);
      recordLoginFailure(globalKey);
    };

    if (
      isLoginRateLimited(rateKey, MAX_MFA_ATTEMPTS) ||
      (ipKey !== null && isLoginRateLimited(ipKey, MAX_IP_ATTEMPTS)) ||
      isLoginRateLimited(globalKey, MAX_GLOBAL_ATTEMPTS)
    ) {
      throw new HttpError(429, "验证尝试过于频繁，请稍后再试");
    }

    if (!challenge) {
      noteFailure();
      await writeAuditLog("__anonymous__", "auth.mfa_failed", {
        ip,
        reason: "invalid_or_expired_challenge",
      });
      throw new HttpError(401, "验证失败或登录已过期，请重新登录");
    }

    let result: MfaLoginResult;
    try {
      result = await verifyMfaLogin(
        challenge.username,
        code,
        challenge.mustChangePassword,
      );
    } catch (error) {
      noteFailure();
      await writeAuditLog(challenge.username, "auth.mfa_failed", {
        ip,
        reason: error instanceof HttpError ? error.message : "internal_error",
      });
      throw error;
    }

    resetLoginFailures(rateKey);
    if (ipKey !== null) resetLoginFailures(ipKey);
    resetLoginFailures(globalKey);

    const token = await signSessionToken(result.user);
    const auditOk = await writeAuditLog(result.user.username, "auth.login", {
      ip,
      role: result.user.role,
      mfa: result.method,
    });
    const response = NextResponse.json(
      { user: result.user },
      { headers: auditWarningHeaders(auditOk) },
    );
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    response.cookies.set(
      MFA_CHALLENGE_COOKIE,
      "",
      expiredMfaChallengeCookieOptions(),
    );
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
