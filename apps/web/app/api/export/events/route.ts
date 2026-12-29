import { NextResponse, type NextRequest } from "next/server";

import { csvFilename, toCsv } from "@/lib/csv";
import { EVENT_SHORT_LABELS } from "@/lib/event-meta";
import { formatDateTime } from "@/lib/format";
import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { parseEventQuery } from "@/lib/server/query-params";
import { exportEvents } from "@/lib/server/queries/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_EXPORT_ROWS = 50_000;

export async function GET(request: NextRequest) {
  try {
    await requireSession();
    const parsed = parseEventQuery(request.nextUrl.searchParams);
    const items = await exportEvents(
      parsed.filters,
      MAX_EXPORT_ROWS + 1,
      parsed.order,
    );
    const truncated = items.length > MAX_EXPORT_ROWS;
    const rows = truncated ? items.slice(0, MAX_EXPORT_ROWS) : items;

    const csv = toCsv(
      [
        "时间",
        "类型",
        "账号",
        "来源 IP",
        "域名/主机",
        "目标",
        "详情",
        "UID",
        "Community ID",
      ],
      rows.map((item) => [
        formatDateTime(item.ts),
        EVENT_SHORT_LABELS[item.type],
        item.account ?? "未关联",
        item.ip,
        item.host,
        item.target,
        item.detail,
        item.uid,
        item.communityId,
      ]),
    );

    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${csvFilename("events")}"`,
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
