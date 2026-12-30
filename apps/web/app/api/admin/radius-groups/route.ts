import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  createRadiusGroup,
  listRadiusGroups,
} from "@/lib/server/radius-groups";
import {
  radiusGroupCreateSchema,
  radiusGroupsQuerySchema,
} from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = radiusGroupsQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listRadiusGroups(parsed.q, parsed.page, parsed.pageSize);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = radiusGroupCreateSchema.parse(await readJson(request));
    await createRadiusGroup(input);
    const auditOk = await writeAuditLog(admin.username, "radius_group.create", {
      groupname: input.groupname,
      members: input.members.length,
      checkAttributes: input.checkAttributes.length,
      replyAttributes: input.replyAttributes.length,
      concurrentLimit: input.concurrentLimit ?? null,
    });
    return NextResponse.json(
      { ok: true },
      { status: 201, headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
