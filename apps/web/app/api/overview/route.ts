import { NextResponse, type NextRequest } from "next/server";

import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { parseOverviewQuery } from "@/lib/server/query-params";
import { getOverview } from "@/lib/server/queries/overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireSession();
    const range = parseOverviewQuery(request.nextUrl.searchParams);
    const data = await getOverview(range);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
