import { NextResponse, type NextRequest } from "next/server";

import { ASSET_CSV_MAX_BYTES } from "@/lib/asset-meta";
import { parseAssetCsv } from "@/lib/server/asset-csv";
import { importAssets } from "@/lib/server/assets";
import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  HttpError,
  readJson,
} from "@/lib/server/http";
import { assetImportSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const input = assetImportSchema.parse(await readJson(request));
    if (Buffer.byteLength(input.csv, "utf8") > ASSET_CSV_MAX_BYTES) {
      throw new HttpError(400, "CSV 文件不能超过 1 MB");
    }
    const parsed = parseAssetCsv(input.csv);

    if (parsed.errors.length > 0) {
      const auditOk = await writeAuditLog(admin.username, "asset.import", {
        ok: false,
        total: parsed.totalRows,
        failed: parsed.errors.length,
      });
      return NextResponse.json(
        {
          ok: false,
          total: parsed.totalRows,
          created: 0,
          updated: 0,
          errors: parsed.errors,
          error: "CSV 校验失败，未导入任何数据",
        },
        { status: 400, headers: auditWarningHeaders(auditOk) },
      );
    }

    const result = await importAssets(parsed.rows);
    const auditOk = await writeAuditLog(admin.username, "asset.import", {
      ok: true,
      total: parsed.rows.length,
      created: result.created,
      updated: result.updated,
    });
    return NextResponse.json(
      {
        ok: true,
        total: parsed.rows.length,
        created: result.created,
        updated: result.updated,
        errors: [],
      },
      { headers: auditWarningHeaders(auditOk) },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
