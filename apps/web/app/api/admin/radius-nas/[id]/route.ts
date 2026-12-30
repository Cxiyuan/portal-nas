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
  deleteRadiusNas,
  getRadiusNas,
  updateRadiusNas,
} from "@/lib/server/radius-nas";
import {
  radiusNasParamSchema,
  radiusNasUpdateSchema,
} from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseNasId(rawId: string): number {
  return radiusNasParamSchema.parse(decodeRouteParam(rawId));
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireAdminSession();
    const { id: rawId } = await context.params;
    const nas = await getRadiusNas(parseNasId(rawId));
    if (!nas) {
      throw new HttpError(404, "NAS 客户端不存在");
    }
    return NextResponse.json(nas);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { id: rawId } = await context.params;
    const id = parseNasId(rawId);
    const input = radiusNasUpdateSchema.parse(await readJson(request));
    await updateRadiusNas(id, input);
    const auditOk = await writeAuditLog(admin.username, "radius_nas.update", {
      id,
      fields: Object.keys(input),
      secretChanged: input.secret !== undefined,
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
  context: { params: Promise<{ id: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { id: rawId } = await context.params;
    const id = parseNasId(rawId);
    const deleted = await deleteRadiusNas(id);
    const auditOk = await writeAuditLog(admin.username, "radius_nas.delete", {
      id,
      nasname: deleted.nasname,
      shortname: deleted.shortname,
      type: deleted.type,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
