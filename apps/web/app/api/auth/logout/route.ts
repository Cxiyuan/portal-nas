import { NextResponse, type NextRequest } from "next/server";

import { writeAuditLog } from "@/lib/server/audit-log";
import {
  expiredCookieOptions,
  getSession,
  SESSION_COOKIE,
} from "@/lib/server/auth";
import { assertSameOrigin, handleRouteError } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await getSession();
    const response = NextResponse.json({ ok: true });
    response.cookies.set(SESSION_COOKIE, "", expiredCookieOptions());
    if (session) {
      await writeAuditLog(session.username, "auth.logout", {});
    }
    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
