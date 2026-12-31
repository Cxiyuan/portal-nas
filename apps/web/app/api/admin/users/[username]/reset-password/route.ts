import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { resetAdminUserPassword } from "@/lib/server/admin-users";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  adminUserResetPasswordSchema,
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
    const { password } = adminUserResetPasswordSchema.parse(
      await readJson(request),
    );
    const result = await resetAdminUserPassword(
      admin.username,
      username,
      password,
    );

    // Never write the password itself (or a hash) to the audit log.
    const auditOk = await writeAuditLog(
      admin.username,
      "admin_user.reset_password",
      { username: result.username },
    );
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
