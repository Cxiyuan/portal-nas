import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import { disableMfa } from "@/lib/server/mfa";
import {
  getClientIp,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { mfaDisableSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await requireSession();
    const { currentPassword, code } = mfaDisableSchema.parse(
      await readJson(request),
    );
    const ip = getClientIp(request);
    const rateKey = `mfa-disable|${ip}|${session.username.toLowerCase()}`;

    if (isLoginRateLimited(rateKey)) {
      throw new HttpError(429, "尝试次数过多，请稍后再试");
    }

    let viaRecovery: boolean;
    try {
      ({ viaRecovery } = await disableMfa(
        session.username,
        currentPassword,
        code,
      ));
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) {
        recordLoginFailure(rateKey);
      }
      throw error;
    }
    resetLoginFailures(rateKey);

    const auditOk = await writeAuditLog(session.username, "auth.mfa_disabled", {
      ip,
      viaRecovery,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
