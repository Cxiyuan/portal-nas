import { NextResponse, type NextRequest } from "next/server";

import { requireAdminSession } from "@/lib/server/auth";
import { listAuditLogs } from "@/lib/server/audit-log";
import { handleRouteError } from "@/lib/server/http";
import { auditLogQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = auditLogQuerySchema.parse({
      page: request.nextUrl.searchParams.get("page") ?? undefined,
      pageSize: request.nextUrl.searchParams.get("pageSize") ?? undefined,
    });
    const result = await listAuditLogs(parsed.page, parsed.pageSize);
    return NextResponse.json(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
