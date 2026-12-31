import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { setAdminUserEnabled } from "@/lib/server/admin-users";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  adminUserEnabledSchema,
  consoleUsernameParamSchema,
} from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ username: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { username: rawUsername } = await context.params;
    const username = consoleUsernameParamSchema.parse(
      decodeRouteParam(rawUsername),
    );
    const { enabled } = adminUserEnabledSchema.parse(await readJson(request));
    const result = await setAdminUserEnabled(admin.username, username, enabled);

    const auditOk = await writeAuditLog(
      admin.username,
      enabled ? "admin_user.enable" : "admin_user.disable",
      {
        username: result.username,
        previousEnabled: result.previousEnabled,
        sessionInvalidated: result.sessionInvalidated,
      },
    );
    return NextResponse.json(
      { ok: true, sessionInvalidated: result.sessionInvalidated },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
