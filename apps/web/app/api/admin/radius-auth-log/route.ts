import { NextResponse, type NextRequest } from "next/server";

import { requireAdminSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { listRadiusAuthLog } from "@/lib/server/radius-auth-log";
import { radiusAuthLogQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = radiusAuthLogQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listRadiusAuthLog(parsed);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
