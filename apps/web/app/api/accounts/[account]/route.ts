import { NextResponse, type NextRequest } from "next/server";

import { requireSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { getAccountDetail } from "@/lib/server/queries/accounts";
import { resolveRange } from "@/lib/ranges";
import { accountParamSchema, accountQuerySchema } from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ account: string }> },
) {
  try {
    await requireSession();
    const { account: rawAccount } = await context.params;
    const account = accountParamSchema.parse(decodeRouteParam(rawAccount));
    const parsed = accountQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const range = resolveRange(parsed, "7d");
    const data = await getAccountDetail(account, range);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}
