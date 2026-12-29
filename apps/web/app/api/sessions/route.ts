import { NextResponse, type NextRequest } from "next/server";

import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { parseSessionQuery } from "@/lib/server/query-params";
import { searchSessions } from "@/lib/server/queries/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireSession();
    const parsed = parseSessionQuery(request.nextUrl.searchParams);
    const data = await searchSessions(
      parsed.filters,
      parsed.page,
      parsed.pageSize,
    );
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
