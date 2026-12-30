import { NextResponse, type NextRequest } from "next/server";

import { auditWarningHeaders, writeAuditLog } from "@/lib/server/audit-log";
import { requireAdminSession } from "@/lib/server/auth";
import { forceDisconnectAccount } from "@/lib/server/force-disconnect";
import {
  assertSameOrigin,
  handleRouteError,
  readJson,
} from "@/lib/server/http";
import { invalidateAccountDetail } from "@/lib/server/queries/accounts";
import type {
  AccountDisconnectResponse,
  SessionUser,
} from "@/lib/types";
import {
  accountDisconnectSchema,
  accountParamSchema,
  type AccountDisconnectInput,
} from "@/lib/validation";
import { decodeRouteParam } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function auditDetail(
  account: string,
  result: AccountDisconnectResponse,
) {
  return {
    account,
    scope: result.scope,
    ip: result.ip,
    targetIps: result.results.map((item) => item.ip),
    disconnectedSessions: result.disconnectedSessions,
    alreadyOfflineSessions: result.alreadyOfflineSessions,
    failedSessions: result.failedSessions,
    results: result.results.map((item) => ({
      ip: item.ip,
      status: item.status,
      sessions: item.sessions,
      disconnected: item.disconnectedSessions,
      alreadyOffline: item.alreadyOfflineSessions,
      failed: item.failedSessions,
      ...(item.error ? { error: item.error } : {}),
    })),
    ...(result.message ? { message: result.message } : {}),
  };
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ account: string }> },
) {
  let admin: SessionUser | null = null;
  let account = "";
  let input: AccountDisconnectInput | null = null;

  try {
    admin = await requireAdminSession();
    assertSameOrigin(request);

    const { account: rawAccount } = await context.params;
    account = accountParamSchema.parse(decodeRouteParam(rawAccount));
    input = accountDisconnectSchema.parse(await readJson(request));

    const result = await forceDisconnectAccount(account, input);
    // The ClickHouse row is closed by the collector's next poll; dropping the
    // account cache prevents the immediate refresh from serving pre-mutation
    // online data.
    invalidateAccountDetail(account);

    const auditOk = await writeAuditLog(
      admin.username,
      "account.force_disconnect",
      auditDetail(account, result),
    );
    const headers = auditWarningHeaders(auditOk);

    if (
      !result.ok &&
      result.disconnectedSessions === 0 &&
      result.alreadyOfflineSessions === 0
    ) {
      const details = result.results
        .filter((item) => item.error)
        .map((item) => `${item.ip}：${item.error}`);
      return NextResponse.json(
        {
          error: "强制下线失败",
          ...(details.length > 0 ? { details } : {}),
          ...result,
        },
        { status: 502, headers },
      );
    }

    return NextResponse.json(result, {
      status: result.ok ? 200 : 207,
      headers,
    });
  } catch (error) {
    if (admin) {
      await writeAuditLog(admin.username, "account.force_disconnect", {
        account,
        scope: input?.scope ?? null,
        ip: input?.scope === "ip" ? input.ip : null,
        targetIps: input?.scope === "ip" ? [input.ip] : [],
        result: "error",
        error:
          error instanceof Error
            ? error.message.slice(0, 500)
            : "unknown error",
      });
    }
    return handleRouteError(error);
  }
}
