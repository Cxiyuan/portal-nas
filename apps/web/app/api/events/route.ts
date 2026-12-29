import { NextResponse, type NextRequest } from "next/server";

import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { parseEventQuery } from "@/lib/server/query-params";
import { searchEvents } from "@/lib/server/queries/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireSession();
    const parsed = parseEventQuery(request.nextUrl.searchParams);
    const data = await searchEvents(
      parsed.filters,
      parsed.page,
      parsed.pageSize,
      parsed.order,
    );
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
