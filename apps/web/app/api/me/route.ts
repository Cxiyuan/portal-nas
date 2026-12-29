import { NextResponse } from "next/server";

import { getSession } from "@/lib/server/auth";
import { handleRouteError, HttpError } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await getSession();
    if (!user) {
      throw new HttpError(401, "未登录");
    }
    return NextResponse.json({ user, username: user.username, role: user.role });
  } catch (error) {
    return handleRouteError(error);
  }
}
