import { NextResponse, type NextRequest } from "next/server";

import { signSessionToken } from "@/lib/jwt";
import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import {
  authenticate,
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
    try {
      user = await authenticate(username, password);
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
    const token = await signSessionToken(user);
    const auditOk = await writeAuditLog(user.username, "auth.login", {
      ip,
      role: user.role,
    });
    const response = NextResponse.json(
      { user },
      { headers: auditWarningHeaders(auditOk) },
    );
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
