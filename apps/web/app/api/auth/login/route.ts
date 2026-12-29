import { NextResponse, type NextRequest } from "next/server";

import { signSessionToken } from "@/lib/jwt";
import { writeAuditLog } from "@/lib/server/audit-log";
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
  isLoginRateLimited,
  MAX_GLOBAL_ATTEMPTS,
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
    const globalKey = "__global_login__";

    if (
      isLoginRateLimited(rateKey) ||
      isLoginRateLimited(globalKey, MAX_GLOBAL_ATTEMPTS)
    ) {
      throw new HttpError(429, "登录尝试过于频繁，请稍后再试");
    }

    let user: SessionUser | null = null;
    try {
      user = await authenticate(username, password);
    } catch (error) {
      recordLoginFailure(rateKey);
      recordLoginFailure(globalKey);
      await writeAuditLog(username, "auth.login_failed", { ip });
      throw error;
    }

    if (!user) {
      recordLoginFailure(rateKey);
      recordLoginFailure(globalKey);
      await writeAuditLog(username, "auth.login_failed", { ip });
      throw new HttpError(401, "用户名或密码错误");
    }

    resetLoginFailures(rateKey);
    const token = await signSessionToken(user);
    const response = NextResponse.json({ user });
    response.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
    await writeAuditLog(user.username, "auth.login", { ip, role: user.role });
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
