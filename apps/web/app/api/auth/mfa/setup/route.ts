import { NextResponse, type NextRequest } from "next/server";

import { requireSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import { startMfaSetup } from "@/lib/server/mfa";
import {
  getClientIp,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
} from "@/lib/server/rate-limit";
import { mfaSetupSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const session = await requireSession();
    const { currentPassword } = mfaSetupSchema.parse(await readJson(request));
    const ip = getClientIp(request);
    const rateKey = `mfa-setup|${ip}|${session.username.toLowerCase()}`;

    if (isLoginRateLimited(rateKey)) {
      throw new HttpError(429, "尝试次数过多，请稍后再试");
    }

    try {
      const setup = await startMfaSetup(session.username, currentPassword);
      resetLoginFailures(rateKey);
      return NextResponse.json(setup);
    } catch (error) {
      if (error instanceof HttpError && error.message === "当前密码不正确") {
        recordLoginFailure(rateKey);
      }
      throw error;
    }
  } catch (error) {
    return handleRouteError(error);
  }
}
