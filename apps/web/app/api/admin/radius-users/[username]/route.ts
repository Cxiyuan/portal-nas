import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { deleteRadiusUser, updateRadiusUser } from "@/lib/server/radius";
import {
  radiusUsernameParamSchema,
  radiusUserUpdateSchema,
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
    const username = radiusUsernameParamSchema.parse(
      decodeRouteParam(rawUsername),
    );
    const input = radiusUserUpdateSchema.parse(await readJson(request));
    await updateRadiusUser(username, input);
    const auditOk = await writeAuditLog(admin.username, "radius_user.update", {
      username,
      fields: Object.keys(input),
      passwordChanged: input.password !== undefined,
      concurrentLimit: input.concurrentLimit,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ username: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { username: rawUsername } = await context.params;
    const username = radiusUsernameParamSchema.parse(
      decodeRouteParam(rawUsername),
    );
    await deleteRadiusUser(username);
    const auditOk = await writeAuditLog(admin.username, "radius_user.delete", {
      username,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
