import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import { enableMfa } from "@/lib/server/mfa";
import {
  getClientIp,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { mfaCodeSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await requireSession();
    const { code } = mfaCodeSchema.parse(await readJson(request));
    const ip = getClientIp(request);
    const rateKey = `mfa-enable|${ip}|${session.username.toLowerCase()}`;

    if (isLoginRateLimited(rateKey)) {
      throw new HttpError(429, "尝试次数过多，请稍后再试");
    }

    let recoveryCodes: string[];
    try {
      ({ recoveryCodes } = await enableMfa(session.username, code));
    } catch (error) {
      if (error instanceof HttpError && error.message === "验证码不正确或已过期") {
        recordLoginFailure(rateKey);
      }
      throw error;
    }
    resetLoginFailures(rateKey);

    const auditOk = await writeAuditLog(session.username, "auth.mfa_enabled", {
      ip,
      recoveryCodes: recoveryCodes.length,
    });
    return NextResponse.json(
      { recoveryCodes },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
