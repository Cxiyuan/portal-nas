import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { deleteAsset, updateAsset } from "@/lib/server/assets";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { assetMacParamSchema, assetUpdateSchema } from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ mac: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { mac: rawMac } = await context.params;
    const mac = assetMacParamSchema.parse(decodeRouteParam(rawMac));
    const input = assetUpdateSchema.parse(await readJson(request));
    const asset = await updateAsset(mac, input);
    const auditOk = await writeAuditLog(admin.username, "asset.update", {
      mac,
      fields: Object.keys(input),
      deviceType: asset.deviceType,
    });
    return NextResponse.json(
      { ok: true, asset },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ mac: string }> },
) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const { mac: rawMac } = await context.params;
    const mac = assetMacParamSchema.parse(decodeRouteParam(rawMac));
    const deleted = await deleteAsset(mac);
    const auditOk = await writeAuditLog(admin.username, "asset.delete", {
      mac: deleted.mac,
      assetId: deleted.assetId,
      deviceType: deleted.deviceType,
    });
    return NextResponse.json(
      { ok: true },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
