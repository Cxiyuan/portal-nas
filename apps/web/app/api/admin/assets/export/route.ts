import { NextResponse, type NextRequest } from "next/server";

import { csvFilename, toCsv } from "@/lib/csv";
import {
  listAssetsForExport,
  listPrinterMacs,
} from "@/lib/server/assets";
import { requireAdminSession } from "@/lib/server/auth";
import { handleRouteError } from "@/lib/server/http";
import { assetExportQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_EXPORT_ROWS = 10_000;

function csvResponse(
  csv: string,
  filename: string,
  truncated: boolean,
): NextResponse {
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
      ...(truncated
        ? {
            "X-Result-Truncated": "true",
            "X-Result-Limit": String(MAX_EXPORT_ROWS),
          }
        : {}),
    },
  });
}

export async function GET(request: NextRequest) {
  try {
    await requireAdminSession();
    const parsed = assetExportQuerySchema.parse(
      Object.fromEntries(request.nextUrl.searchParams.entries()),
    );

    if (parsed.scope === "printer") {
      const macs = await listPrinterMacs(MAX_EXPORT_ROWS + 1);
      const truncated = macs.length > MAX_EXPORT_ROWS;
      const rows = truncated ? macs.slice(0, MAX_EXPORT_ROWS) : macs;
      const csv = toCsv(
        ["mac"],
        rows.map((mac) => [mac]),
      );
      return csvResponse(csv, csvFilename("printer-macs"), truncated);
    }

    const assets = await listAssetsForExport(MAX_EXPORT_ROWS + 1);
    const truncated = assets.length > MAX_EXPORT_ROWS;
    const rows = truncated ? assets.slice(0, MAX_EXPORT_ROWS) : assets;
    const csv = toCsv(
      [
        "mac",
        "asset_id",
        "owner",
        "department",
        "device_type",
        "description",
        "updated_at",
      ],
      rows.map((asset) => [
        asset.mac,
        asset.assetId,
        asset.owner,
        asset.department,
        asset.deviceType,
        asset.description,
        asset.updatedAt,
      ]),
    );
    return csvResponse(csv, csvFilename("assets"), truncated);
  } catch (error) {
    return handleRouteError(error);
  }
}
