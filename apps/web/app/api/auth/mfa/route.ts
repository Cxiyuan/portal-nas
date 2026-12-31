import { NextResponse } from "next/server";

import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { getMfaStatus } from "@/lib/server/mfa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const session = await requireSession();
    return NextResponse.json(await getMfaStatus(session.username));
  } catch (error) {
    return handleRouteError(error);
  }
}
