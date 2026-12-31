import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import { createAsset, listAssets } from "@/lib/server/assets";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { assetCreateSchema, assetsQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = assetsQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );
    const data = await listAssets(parsed.q, parsed.page, parsed.pageSize);
    return NextResponse.json(data);
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = assetCreateSchema.parse(await readJson(request));
    const asset = await createAsset(input);
    const auditOk = await writeAuditLog(admin.username, "asset.create", {
      mac: asset.mac,
      assetId: asset.assetId,
      deviceType: asset.deviceType,
    });
    return NextResponse.json(
      { ok: true, asset },
      { status: 201, headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
