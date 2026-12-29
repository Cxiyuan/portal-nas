import type { ApplyResult, HealthCheck, RadiusHealth } from "../types";
import { HttpError } from "./http";

const APPLY_PATHS = {
  zeek: "/apply/zeek",
  collector: "/apply/collector",
  "clickhouse-ttl": "/apply/clickhouse-ttl",
  freeradius: "/apply/freeradius",
} as const;

export type ApplyKind = keyof typeof APPLY_PATHS;

function config(): { base: string; token: string } {
  return {
    base: (process.env.OPS_AGENT_URL ?? "").trim().replace(/\/+$/, ""),
    token: (process.env.OPS_AGENT_TOKEN ?? "").trim(),
  };
}

function extractErrorMessage(data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const error = (data as Record<string, unknown>).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    const message =
      typeof record.message === "string" ? record.message : undefined;
    const code = typeof record.code === "string" ? record.code : undefined;
    if (message) return code ? `${code}: ${message}` : message;
  }
  return null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export async function callOpsAgentApply(
  kind: ApplyKind,
): Promise<ApplyResult> {
  const { base, token } = config();
  if (!base) {
    throw new HttpError(503, "未配置运维代理地址（OPS_AGENT_URL）");
  }
  if (!token) {
    throw new HttpError(503, "未配置运维代理令牌（OPS_AGENT_TOKEN）");
  }

  let response: Response;
  try {
    response = await fetch(`${base}${APPLY_PATHS[kind]}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new HttpError(502, "无法连接运维代理，请检查 OPS_AGENT_URL");
  }

  const text = await response.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = null;
  }

  if (!response.ok) {
    const message =
      extractErrorMessage(data) ?? `运维代理返回 HTTP ${response.status}`;
    const status =
      response.status === 400
        ? 400
        : response.status === 503
          ? 503
          : 502;
    throw new HttpError(status, `应用配置失败：${message}`);
  }

  const record = (data ?? {}) as Record<string, unknown>;
  const restarted = Array.isArray(record.restarted)
    ? record.restarted.filter((item): item is string => typeof item === "string")
    : undefined;
  const tables = Array.isArray(record.tables)
    ? record.tables.filter((item): item is string => typeof item === "string")
    : undefined;

  return {
    ok: true,
    service: asString(record.service),
    appliedAt: asString(record.appliedAt),
    restarted,
    retentionDays:
      typeof record.retentionDays === "number"
        ? record.retentionDays
        : undefined,
    tables,
    message: "配置已应用",
  };
}

export async function getRadiusHealth(): Promise<RadiusHealth> {
  const started = Date.now();
  const { base, token } = config();
  if (!base) {
    return { ok: false, error: "未配置 OPS_AGENT_URL" };
  }

  try {
    const response = await fetch(`${base}/health/radius`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    let data: Record<string, unknown> | null = null;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }

    if (!response.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error:
          extractErrorMessage(data) ?? `运维代理返回 HTTP ${response.status}`,
      };
    }
    if (!data) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        error: "运维代理返回了非 JSON 响应",
      };
    }

    // ops-agent answers 200 even when the probe fails (ok=false), so rely on
    // the payload flag rather than the HTTP status.
    const ok = data.ok === true;
    const lastInvalid = data.lastInvalidAuthenticatorAt;
    return {
      ok,
      latencyMs:
        typeof data.latencyMs === "number"
          ? data.latencyMs
          : Date.now() - started,
      probeReply: asString(data.probeReply),
      invalidAuthenticatorCount:
        typeof data.invalidAuthenticatorCount === "number"
          ? data.invalidAuthenticatorCount
          : undefined,
      lastInvalidAuthenticatorAt:
        typeof lastInvalid === "string"
          ? lastInvalid
          : lastInvalid === null
            ? null
            : undefined,
      logAvailable:
        typeof data.logAvailable === "boolean"
          ? data.logAvailable
          : undefined,
      detail: asString(data.detail),
      error: ok
        ? undefined
        : (asString(data.error) ?? "RADIUS 健康检查未通过"),
    };
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: "无法连接运维代理",
    };
  }
}

export async function getOpsAgentHealth(): Promise<HealthCheck> {
  const started = Date.now();
  const { base, token } = config();
  if (!base) {
    return { ok: false, error: "未配置 OPS_AGENT_URL" };
  }

  try {
    const response = await fetch(`${base}/health`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });

    let data: Record<string, unknown> | null = null;
    try {
      data = (await response.json()) as Record<string, unknown>;
    } catch {
      data = null;
    }

    const dependencies: Record<string, boolean> = {};
    if (data?.dependencies && typeof data.dependencies === "object") {
      for (const [key, value] of Object.entries(
        data.dependencies as Record<string, unknown>,
      )) {
        if (typeof value === "boolean") dependencies[key] = value;
      }
    }

    const ok =
      response.ok &&
      data?.ok !== false &&
      Object.values(dependencies).every(Boolean);
    return {
      ok,
      latencyMs: Date.now() - started,
      version: typeof data?.version === "string" ? data.version : undefined,
      dependencies:
        Object.keys(dependencies).length > 0 ? dependencies : undefined,
      error: ok
        ? undefined
        : Object.values(dependencies).some((value) => !value)
          ? "运维代理依赖检查未通过"
          : "运维代理健康检查未通过",
    };
  } catch {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: "无法连接运维代理",
    };
  }
}
