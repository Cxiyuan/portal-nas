import { NextResponse } from "next/server";

import { requireAdminSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { getHealth } from "@/lib/server/queries/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireAdminSession();
    const data = await getHealth();
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
