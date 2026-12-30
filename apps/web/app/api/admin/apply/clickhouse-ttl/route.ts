import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import { assertSameOrigin, handleRouteError } from "@/lib/server/http";
import { callOpsAgentApply } from "@/lib/server/ops-agent";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const result = await callOpsAgentApply("clickhouse-ttl");
    const auditOk = await writeAuditLog(admin.username, "ops.apply_clickhouse_ttl", {
      service: result.service,
      appliedAt: result.appliedAt,
      retentionDays: result.retentionDays,
      tables: result.tables,
    });
    return NextResponse.json(
      result,
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
