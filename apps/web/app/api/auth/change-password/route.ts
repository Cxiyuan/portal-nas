import { NextResponse, type NextRequest } from "next/server";

import { signSessionToken } from "@/lib/jwt";
import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import {
  changePassword,
  requireSession,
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
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { changePasswordSchema } from "@/lib/validation";
import type { SessionUser } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    // This endpoint is the one exception to the forced-change gate; logout
    // and /api/me use getSession() and stay reachable as well.
    const session = await requireSession({ allowMustChangePassword: true });
    const { currentPassword, newPassword } = changePasswordSchema.parse(
      await readJson(request),
    );
    const ip = getClientIp(request);
    const rateKey = `change-password|${ip}|${session.username.toLowerCase()}`;

    if (isLoginRateLimited(rateKey)) {
      throw new HttpError(429, "尝试次数过多，请稍后再试");
    }

    try {
      await changePassword(session.username, currentPassword, newPassword);
    } catch (error) {
      if (
        error instanceof HttpError &&
        error.message === "当前密码不正确"
      ) {
        recordLoginFailure(rateKey);
      }
      throw error;
    }
    resetLoginFailures(rateKey);

    // Re-issue the session without the forced-change flag so the operator is
    // not logged out and normal API access resumes immediately.
    const user: SessionUser = {
      username: session.username,
      role: session.role,
    };
    const token = await signSessionToken(user);
    const auditOk = await writeAuditLog(
      session.username,
      "auth.password_changed",
      { ip },
    );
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
