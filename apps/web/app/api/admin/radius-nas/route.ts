import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { createRadiusNas, listRadiusNas } from "@/lib/server/radius-nas";
import {
  radiusNasCreateSchema,
  radiusNasQuerySchema,
} from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = radiusNasQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listRadiusNas(parsed.q, parsed.page, parsed.pageSize);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = radiusNasCreateSchema.parse(await readJson(request));
    const id = await createRadiusNas(input);
    const auditOk = await writeAuditLog(admin.username, "radius_nas.create", {
      id,
      nasname: input.nasname,
      shortname: input.shortname,
      type: input.type,
      hasSecret: true,
    });
    return NextResponse.json(
      { ok: true, id },
      { status: 201, headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
