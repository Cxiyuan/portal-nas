import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { updateAdminUserRole } from "@/lib/server/admin-users";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  adminUserRoleSchema,
  consoleUsernameParamSchema,
} from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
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
    const { role } = adminUserRoleSchema.parse(await readJson(request));
    const result = await updateAdminUserRole(admin.username, username, role);

    const auditOk = await writeAuditLog(admin.username, "admin_user.update", {
      username: result.username,
      role,
      previousRole: result.previousRole,
      sessionInvalidated: result.sessionInvalidated,
    });
    return NextResponse.json(
      { ok: true, sessionInvalidated: result.sessionInvalidated },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
