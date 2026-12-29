import { NextResponse, type NextRequest } from "next/server";

import { writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { getSettingItems, updateSettings } from "@/lib/server/settings";
import { settingsUpdateSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireAdminSession();
    const items = await getSettingItems();
    return NextResponse.json({ items });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PUT(request: NextRequest) {
  try {
    const admin = await requireAdminSession();
    assertSameOrigin(request);
    const body = settingsUpdateSchema.parse(await readJson(request));
    const items = await updateSettings(body.values);
    await writeAuditLog(admin.username, "settings.update", {
      keys: Object.keys(body.values),
    });
    return NextResponse.json({ items });
  } catch (error) {
    return handleRouteError(error);
  }
}
