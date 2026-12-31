import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import {
  createAdminUser,
  listAdminUsers,
} from "@/lib/server/admin-users";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import {
  adminUserCreateSchema,
  adminUsersQuerySchema,
} from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    const parsed = adminUsersQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listAdminUsers(
      admin.username,
      parsed.q,
      parsed.page,
      parsed.pageSize,
    );
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = adminUserCreateSchema.parse(await readJson(request));
    const created = await createAdminUser(input);
    const auditOk = await writeAuditLog(admin.username, "admin_user.create", {
      username: created.username,
      role: input.role,
      enabled: true,
    });
    return NextResponse.json(
      { ok: true, username: created.username },
      { status: 201, headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
