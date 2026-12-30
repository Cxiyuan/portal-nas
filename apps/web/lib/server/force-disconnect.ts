import { isIP } from "node:net";

import type {
  AccountDisconnectResponse,
  AccountDisconnectScope,
  AccountDisconnectTargetResult,
  AccountDisconnectTargetStatus,
} from "../types";
import { HttpError } from "./http";
import { disconnectCaptivePortalSession } from "./opnsense";
import {
  accountHasIpHistory,
  getAccountOnlineTargets,
} from "./queries/accounts";
import { getOpnsenseApiConfig, type OpnsenseApiConfig } from "./settings";

export type ForceDisconnectInput =
  | { scope: "account" }
  | { scope: "ip"; ip: string };

type SessionOutcome =
  | { status: "disconnected" }
  | { status: "already_offline" }
  | { status: "failed"; error: string };

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : "OPNsense 调用失败";
}

function emptyResult(
  account: string,
  scope: AccountDisconnectScope,
  ip: string | null,
  message: string,
  result?: AccountDisconnectTargetResult,
): AccountDisconnectResponse {
  return {
    ok: true,
    account,
    scope,
    ip,
    results: result ? [result] : [],
    disconnectedSessions: 0,
    alreadyOfflineSessions: 0,
    failedSessions: 0,
    message,
    generatedAt: new Date().toISOString(),
  };
}

function targetStatus(
  sessions: number,
  disconnected: number,
  alreadyOffline: number,
  failed: number,
): AccountDisconnectTargetStatus {
  if (sessions === 0) return "not_online";
  if (failed === sessions) return "failed";
  if (failed > 0) return "partial";
  if (disconnected > 0) return "disconnected";
  return "already_offline";
}

async function resolveSessionOutcome(
  sessionId: string,
  config: OpnsenseApiConfig,
  outcomes: Map<string, SessionOutcome>,
): Promise<SessionOutcome> {
  const cached = outcomes.get(sessionId);
  if (cached) return cached;

  let outcome: SessionOutcome;
  try {
    const status = await disconnectCaptivePortalSession(sessionId, config);
    outcome = { status };
  } catch (error) {
    outcome = { status: "failed", error: describeError(error) };
  }
  outcomes.set(sessionId, outcome);
  return outcome;
}

/**
 * Force-disconnect a snapshot of the account's currently open user sessions.
 *
 * OPNsense 26.7 only exposes session-level disconnect (form `sessionId`), so
 * an IP-scoped request is resolved to that IP's current session IDs first.
 * A roaming/dual-stack session can therefore take all of its IPs down.
 * Already-removed sessions answer `terminateCause=UNKNOWN`; that is reported
 * as `already_offline` rather than an error so retries stay idempotent.
 */
export async function forceDisconnectAccount(
  account: string,
  input: ForceDisconnectInput,
): Promise<AccountDisconnectResponse> {
  if (input.scope === "ip" && isIP(input.ip) === 0) {
    throw new HttpError(400, "IP 地址格式无效");
  }

  const requestedIp = input.scope === "ip" ? input.ip : null;
  const targets = await getAccountOnlineTargets(
    account,
    requestedIp ?? undefined,
  );

  if (targets.length === 0) {
    if (requestedIp) {
      const known = await accountHasIpHistory(account, requestedIp);
      if (!known) {
        throw new HttpError(404, "该 IP 不属于该账号");
      }
      return emptyResult(
        account,
        input.scope,
        requestedIp,
        "该 IP 当前已离线",
        {
          ip: requestedIp,
          sessions: 0,
          disconnectedSessions: 0,
          alreadyOfflineSessions: 0,
          failedSessions: 0,
          status: "not_online",
        },
      );
    }
    return emptyResult(
      account,
      input.scope,
      null,
      "该账号当前无在线会话",
    );
  }

  const config = await getOpnsenseApiConfig();
  // One session may appear under several IP rows; call OPNsense once and
  // reuse the outcome so retries/aggregates count unique sessions.
  const outcomes = new Map<string, SessionOutcome>();
  const results: AccountDisconnectTargetResult[] = [];

  for (const target of targets) {
    let disconnected = 0;
    let alreadyOffline = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const sessionId of target.sessionIds) {
      const outcome = await resolveSessionOutcome(
        sessionId,
        config,
        outcomes,
      );

      if (outcome.status === "disconnected") {
        disconnected += 1;
      } else if (outcome.status === "already_offline") {
        alreadyOffline += 1;
      } else {
        failed += 1;
        if (outcome.error) errors.push(outcome.error);
      }
    }

    const sessions = target.sessionIds.length;
    const uniqueErrors = Array.from(new Set(errors)).join("；").slice(0, 500);
    results.push({
      ip: target.ip,
      sessions,
      disconnectedSessions: disconnected,
      alreadyOfflineSessions: alreadyOffline,
      failedSessions: failed,
      status: targetStatus(sessions, disconnected, alreadyOffline, failed),
      ...(uniqueErrors ? { error: uniqueErrors } : {}),
    });
  }

  let disconnectedSessions = 0;
  let alreadyOfflineSessions = 0;
  let failedSessions = 0;
  for (const outcome of outcomes.values()) {
    if (outcome.status === "disconnected") {
      disconnectedSessions += 1;
    } else if (outcome.status === "already_offline") {
      alreadyOfflineSessions += 1;
    } else {
      failedSessions += 1;
    }
  }

  return {
    ok: failedSessions === 0,
    account,
    scope: input.scope,
    ip: requestedIp,
    results,
    disconnectedSessions,
    alreadyOfflineSessions,
    failedSessions,
    generatedAt: new Date().toISOString(),
  };
}
