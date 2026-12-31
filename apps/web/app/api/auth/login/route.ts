import { NextResponse, type NextRequest } from "next/server";

import {
  MFA_CHALLENGE_COOKIE,
  MFA_CHALLENGE_MAX_AGE_SECONDS,
  signMfaChallengeToken,
  signSessionToken,
} from "@/lib/jwt";
import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import {
  authenticate,
  expiredMfaChallengeCookieOptions,
  mfaChallengeCookieOptions,
  sessionCookieOptions,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import {
  getClientIp,
  isKnownClientIp,
  isLoginRateLimited,
  MAX_GLOBAL_ATTEMPTS,
  MAX_IP_ATTEMPTS,
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { loginSchema } from "@/lib/validation";
import type { SessionUser } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const body = await readJson(request);
    const { username, password } = loginSchema.parse(body);
    const ip = getClientIp(request);
    const rateKey = `${ip}|${username.toLowerCase()}`;
    // When the real peer address is known, also cap all usernames from that
    // source (password spraying). With TRUST_PROXY unset the app cannot see
    // the peer, so only the per-username and (raised) global buckets apply.
    const ipKey = isKnownClientIp(ip) ? `ip|${ip}` : null;
    const globalKey = "__global_login__";

    const noteFailure = () => {
      recordLoginFailure(rateKey);
      if (ipKey !== null) recordLoginFailure(ipKey);
      recordLoginFailure(globalKey);
    };

    if (
      isLoginRateLimited(rateKey) ||
      (ipKey !== null && isLoginRateLimited(ipKey, MAX_IP_ATTEMPTS)) ||
      isLoginRateLimited(globalKey, MAX_GLOBAL_ATTEMPTS)
    ) {
      throw new HttpError(429, "登录尝试过于频繁，请稍后再试");
    }

    let user: SessionUser | null = null;
    let mfaEnabled = false;
    let mfaConfigured = true;
    try {
      const result = await authenticate(username, password);
      user = result.user;
      mfaEnabled = result.mfaEnabled;
      mfaConfigured = result.mfaConfigured;
    } catch (error) {
      noteFailure();
      await writeAuditLog(username, "auth.login_failed", { ip });
      throw error;
    }

    if (!user) {
      noteFailure();
      await writeAuditLog(username, "auth.login_failed", { ip });
      throw new HttpError(401, "用户名或密码错误");
    }

    resetLoginFailures(rateKey);

    if (mfaEnabled) {
      if (!mfaConfigured) {
        await writeAuditLog(user.username, "auth.mfa_config_error", { ip });
        throw new HttpError(
          500,
          "两步验证配置异常，请联系管理员重置两步验证",
        );
      }

      // Password is correct, but no full session is issued yet. The signed,
      // HttpOnly challenge cookie is bound to this username and expires in
      // five minutes; it is never accepted as a session token.
      const challengeToken = await signMfaChallengeToken({
        username: user.username,
        mustChangePassword: user.mustChangePassword === true,
      });
      const auditOk = await writeAuditLog(user.username, "auth.mfa_challenge", {
        ip,
        role: user.role,
      });
      const response = NextResponse.json(
        {
          mfaRequired: true,
          challengeExpiresAt: new Date(
            Date.now() + MFA_CHALLENGE_MAX_AGE_SECONDS * 1000,
          ).toISOString(),
        },
        { headers: auditWarningHeaders(auditOk) },
      );
      response.cookies.set(
        MFA_CHALLENGE_COOKIE,
        challengeToken,
        mfaChallengeCookieOptions(),
      );
      return response;
    }

    const token = await signSessionToken(user);
    const auditOk = await writeAuditLog(user.username, "auth.login", {
      ip,
      role: user.role,
      mfa: false,
    });
    const response = NextResponse.json(
      { user },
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
