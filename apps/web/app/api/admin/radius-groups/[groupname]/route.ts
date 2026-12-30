import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import {
  deleteRadiusGroup,
  getRadiusGroup,
  updateRadiusGroup,
} from "@/lib/server/radius-groups";
import {
  radiusGroupParamSchema,
  radiusGroupUpdateSchema,
} from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ groupname: string }> },
) {
  try {
    await requireAdminSession();
    const { groupname: rawGroupname } = await context.params;
    const groupname = radiusGroupParamSchema.parse(
      decodeRouteParam(rawGroupname),
    );
    const group = await getRadiusGroup(groupname);
    if (!group) {
      throw new HttpError(404, "用户组不存在");
    }
    return NextResponse.json(group);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ groupname: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { groupname: rawGroupname } = await context.params;
    const groupname = radiusGroupParamSchema.parse(
      decodeRouteParam(rawGroupname),
    );
    const input = radiusGroupUpdateSchema.parse(await readJson(request));
    await updateRadiusGroup(groupname, input);
    const auditOk = await writeAuditLog(admin.username, "radius_group.update", {
      groupname,
      members: input.members.length,
      checkAttributes: input.checkAttributes.length,
      replyAttributes: input.replyAttributes.length,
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
  context: { params: Promise<{ groupname: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { groupname: rawGroupname } = await context.params;
    const groupname = radiusGroupParamSchema.parse(
      decodeRouteParam(rawGroupname),
    );
    await deleteRadiusGroup(groupname);
    const auditOk = await writeAuditLog(admin.username, "radius_group.delete", {
      groupname,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
