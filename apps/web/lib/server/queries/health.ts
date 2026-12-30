import { readFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import type { HealthCheck, HealthResponse } from "../../types";
import { chJson, chTable } from "../clickhouse";
import { getPool } from "../mariadb";
import { getOpsAgentHealth, getRadiusHealth } from "../ops-agent";

const collectorHealthFileSchema = z
  .object({
    ok: z.boolean().optional(),
    updatedAt: z.string().nullish(),
    lastPollAt: z.string().nullish(),
    pollSeconds: z.number().positive().optional(),
    activeSessions: z.number().optional(),
    openSessions: z.number().optional(),
    suspectClientIps: z.number().optional(),
    multiClientIpSessions: z.number().optional(),
    accounting: z
      .object({
        ok: z.boolean().nullish(),
        activeSessions: z.number().optional(),
        matchedSessions: z.number().optional(),
        openRadacctRows: z.number().optional(),
        lastWriteAt: z.string().nullish(),
        staleAfterSeconds: z.number().optional(),
        detail: z.string().optional(),
      })
      .optional(),
  })
  .passthrough();

function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "未知错误";
}

async function checkClickHouse(): Promise<HealthCheck> {
  const started = Date.now();
  try {
    // Tiny liveness probe: bypass the web query slot so the health page
    // cannot sit behind a heavy events/overview query. Heavy queries keep
    // using the global slot and the per-query memory caps.
    await chJson("SELECT 1 AS ok", undefined, undefined, { skipQueue: true });
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: errorMessage(error),
    };
  }
}

async function checkMariaDb(): Promise<HealthCheck> {
  const started = Date.now();
  try {
    await getPool().query("SELECT 1 AS ok");
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: errorMessage(error),
    };
  }
}

async function checkZeek(): Promise<HealthCheck> {
  const started = Date.now();
  try {
    const rows = await chJson<{ last_ms: string | number | null }>(
      `SELECT toUnixTimestamp64Milli(max(ts)) AS last_ms
         FROM ${chTable("events")}`,
      undefined,
      undefined,
      { skipQueue: true },
    );
    const lastMs = rows[0]?.last_ms;
    const lastMsNumber =
      lastMs === null || lastMs === undefined ? 0 : Number(lastMs);
    const hasEvents = Number.isFinite(lastMsNumber) && lastMsNumber > 0;
    const lastEventAt = hasEvents ? isoFromMs(lastMsNumber) : null;
    // Night-time offices often have no events for hours. A 24h window avoids
    // false alarms while still catching a dead sensor within a day.
    const fresh =
      hasEvents && Date.now() - lastMsNumber <= 24 * 60 * 60_000;

    return {
      ok: fresh,
      latencyMs: Date.now() - started,
      lastEventAt,
      detail: fresh
        ? "最近 24 小时内有事件写入"
        : lastEventAt
          ? "最近 24 小时没有新事件"
          : "尚无事件数据",
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: errorMessage(error),
    };
  }
}

function isoFromMs(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined || value === "") return null;
  const ms = Number(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

async function checkCollector(): Promise<HealthCheck> {
  const filePath =
    process.env.COLLECTOR_HEALTH_FILE ??
    path.join(
      process.env.DATA_ROOT ?? "/root/data",
      "runtime",
      "collector.health.json",
    );

  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = collectorHealthFileSchema.parse(JSON.parse(raw));
    const freshAt = isoOrNull(parsed.updatedAt ?? parsed.lastPollAt);
    const pollSeconds = parsed.pollSeconds ?? 10;
    const freshAfter = Math.max(60_000, 3 * pollSeconds * 1000);
    const freshMs = freshAt ? Date.parse(freshAt) : Number.NaN;
    const fresh =
      Number.isFinite(freshMs) && Date.now() - freshMs <= freshAfter;
    const accounting = parsed.accounting;
    const accountingFailed = accounting?.ok === false;
    const healthy = parsed.ok === true && fresh && !accountingFailed;
    return {
      ok: healthy,
      lastPollAt: isoOrNull(parsed.lastPollAt ?? parsed.updatedAt),
      openSessions: parsed.activeSessions ?? parsed.openSessions,
      suspectClientIps: parsed.suspectClientIps,
      multiClientIpSessions: parsed.multiClientIpSessions,
      accountingOk: accounting?.ok ?? null,
      accountingLastWriteAt: isoOrNull(accounting?.lastWriteAt),
      accountingOpenRows: accounting?.openRadacctRows,
      accountingMatchedSessions: accounting?.matchedSessions,
      accountingActiveSessions: accounting?.activeSessions,
      accountingDetail: accounting?.detail,
      source: "health_file",
      detail: healthy
        ? accounting?.detail
          ? `采集器健康文件有效；${accounting.detail}`
          : "采集器健康文件有效"
        : accountingFailed
          ? (accounting?.detail ?? "radacct accounting 异常")
          : parsed.ok !== true
            ? "采集器报告异常"
            : !freshAt
              ? "采集器健康文件缺少更新时间"
              : "采集器健康文件已过期",
    };
  } catch {
    // The web container may not mount /root/data; fall back to inference.
  }

  try {
    const rows = await chJson<{
      open_sessions: string | number;
      last_ms: string | number | null;
    }>(
      `SELECT
          countIf(end_ts IS NULL) AS open_sessions,
          max(updated_ms) AS last_ms
         FROM ${chTable("auth_sessions")} FINAL`,
      undefined,
      undefined,
      { skipQueue: true },
    );

    const openSessions = Number(rows[0]?.open_sessions ?? 0);
    const lastMs = rows[0]?.last_ms;
    const lastMsNumber =
      lastMs === null || lastMs === undefined ? 0 : Number(lastMs);
    const hasSamples = Number.isFinite(lastMsNumber) && lastMsNumber > 0;
    const fresh =
      hasSamples && Date.now() - lastMsNumber <= 2 * 3_600_000;
    // No auth_sessions samples means the collector has never completed a
    // poll (or the table is empty); never report that as healthy.
    const ok = hasSamples && fresh;

    return {
      ok,
      lastPollAt: hasSamples ? isoFromMs(lastMsNumber) : null,
      openSessions,
      source: "inferred",
      detail: !hasSamples
        ? "尚无认证会话数据，无法确认采集器状态"
        : openSessions === 0
          ? "当前无在线会话，最近会话数据仍在更新"
          : fresh
            ? "在线会话数据持续更新（推断）"
            : "在线会话超过 2 小时未更新，采集器可能异常",
    };
  } catch (error) {
    return {
      ok: false,
      source: "inferred",
      error: errorMessage(error),
    };
  }
}

export async function getHealth(): Promise<HealthResponse> {
  const [clickhouse, mariadb, zeek, collector, opsAgent, radius] =
    await Promise.all([
      checkClickHouse(),
      checkMariaDb(),
      checkZeek(),
      checkCollector(),
      getOpsAgentHealth(),
      getRadiusHealth(),
    ]);

  return {
    clickhouse,
    mariadb,
    zeek,
    collector,
    opsAgent,
    radius,
    checkedAt: new Date().toISOString(),
  };
}
