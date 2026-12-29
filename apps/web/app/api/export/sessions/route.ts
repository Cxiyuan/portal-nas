import { NextResponse, type NextRequest } from "next/server";

import { csvFilename, toCsv } from "@/lib/csv";
import {
  authMethodLabel,
  formatDateTime,
  principalTypeLabel,
} from "@/lib/format";
import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { parseSessionQuery } from "@/lib/server/query-params";
import { exportSessions } from "@/lib/server/queries/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_EXPORT_ROWS = 20_000;

export async function GET(request: NextRequest) {
  try {
    await requireSession();
    const parsed = parseSessionQuery(request.nextUrl.searchParams);
    const items = await exportSessions(parsed.filters, MAX_EXPORT_ROWS + 1);
    const truncated = items.length > MAX_EXPORT_ROWS;
    const rows = truncated ? items.slice(0, MAX_EXPORT_ROWS) : items;

    const csv = toCsv(
      [
        "会话 ID",
        "账号",
        "主体类型",
        "客户端 IP",
        "MAC",
        "开始时间",
        "结束时间",
        "上行字节",
        "下行字节",
        "认证方式",
        "区域",
        "NAS",
        "结束原因",
      ],
      rows.map((item) => [
        item.sessionId,
        item.account || (item.principalType === "device" ? "设备" : ""),
        principalTypeLabel(item.principalType),
        item.ip,
        item.mac,
        formatDateTime(item.start),
        item.end ? formatDateTime(item.end) : "在线",
        item.bytesIn,
        item.bytesOut,
        authMethodLabel(item.authMethod),
        item.zone,
        item.nasId,
        item.endReason,
      ]),
    );

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${csvFilename("sessions")}"`,
        "Cache-Control": "no-store",
        ...(truncated
          ? { "X-Result-Truncated": "true", "X-Result-Limit": String(MAX_EXPORT_ROWS) }
          : {}),
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
