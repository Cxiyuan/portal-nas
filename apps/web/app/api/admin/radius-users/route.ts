import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  createRadiusUser,
  listRadiusUsers,
} from "@/lib/server/radius";
import { getRadiusTimeoutDefaults } from "@/lib/server/settings";
import {
  radiusUserCreateSchema,
  radiusUsersQuerySchema,
} from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = radiusUsersQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listRadiusUsers(parsed.q, parsed.page, parsed.pageSize);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = radiusUserCreateSchema.parse(await readJson(request));
    const defaults = await getRadiusTimeoutDefaults();
    await createRadiusUser(input, defaults);
    const auditOk = await writeAuditLog(admin.username, "radius_user.create", {
      username: input.username,
      hasPassword: true,
      timeouts: {
        sessionTimeout: input.sessionTimeout,
        idleTimeout: input.idleTimeout,
        interimInterval: input.interimInterval,
      },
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
