import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { resetAdminUserMfa } from "@/lib/server/admin-users";
import { requireAdminSession } from "@/lib/server/auth";
import { assertSameOrigin, handleRouteError } from "@/lib/server/http";
import { consoleUsernameParamSchema } from "@/lib/validation";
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
    const result = await resetAdminUserMfa(admin.username, username);

    const auditOk = await writeAuditLog(admin.username, "admin_user.reset_mfa", {
      username: result.username,
      wasEnabled: result.wasEnabled,
      hadPendingSetup: result.hadPendingSetup,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
