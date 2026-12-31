import { NextResponse, type NextRequest } from "next/server";

import {
  auditWarningHeaders,
  writeAuditLog,
} from "@/lib/server/audit-log";
import {
  expiredCookieOptions,
  expiredMfaChallengeCookieOptions,
  getSession,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import { MFA_CHALLENGE_COOKIE } from "@/lib/jwt";
import { assertSameOrigin, handleRouteError } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    const auditOk = session
      ? await writeAuditLog(session.username, "auth.logout", {})
      : true;
    const response = NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
    response.cookies.set(SESSION_COOKIE, "", expiredCookieOptions());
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
