import {
  request as httpRequest,
  type IncomingMessage,
  type RequestOptions,
} from "node:http";
import { request as httpsRequest } from "node:https";

import { HttpError } from "./http";
import type { OpnsenseApiConfig } from "./settings";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export type OpnsenseDisconnectStatus = "disconnected" | "already_offline";

interface HttpResponse {
  status: number;
  body: string;
}

/**
 * OPNsense captive portal disconnect, verified against core stable/26.7
 * (HEAD 48ca8f6, 2026-12-16):
 *
 * - SessionController::disconnectAction() requires the POST form field
 *   `sessionId`; the `{zoneid}` path argument is documented as deprecated and
 *   is not used by the method.
 *   https://github.com/opnsense/core/blob/stable/26.7/src/opnsense/mvc/app/controllers/OPNsense/CaptivePortal/Api/SessionController.php#L88-L108
 * - configd runs scripts/captiveportal/disconnect.py; an unknown/already
 *   removed session returns `{"terminateCause":"UNKNOWN"}`, while a removed
 *   session returns its client record with `terminateCause` set to the reason.
 *   https://github.com/opnsense/core/blob/stable/26.7/src/opnsense/scripts/captiveportal/disconnect.py#L41-L49
 *
 * Keep this file as the single place to adjust if a future OPNsense version
 * changes the parameter name or response shape.
 */
function buildDisconnectUrl(config: OpnsenseApiConfig): URL {
  const base = new URL(config.baseUrl);
  const prefix = base.pathname.replace(/\/+$/, "");
  const url = new URL(base.toString());
  url.pathname = `${prefix}/api/captiveportal/session/disconnect/${config.zoneId}`;
  url.search = "";
  url.hash = "";
  return url;
}

function describeRequestError(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message;
    if (/certificate|self[- ]signed|CERT_/i.test(message)) {
      return "TLS 校验失败，请检查 OPNsense 证书或 OPNSENSE_VERIFY_TLS";
    }
    if (message.includes("timed out")) {
      return "OPNsense API 请求超时";
    }
    return message.slice(0, 200);
  }
  return "OPNsense API 请求失败";
}

function postForm(
  url: URL,
  form: string,
  config: OpnsenseApiConfig,
): Promise<HttpResponse> {
  const body = Buffer.from(form, "utf8");
  const authorization = Buffer.from(
    `${config.apiKey}:${config.apiSecret}`,
    "utf8",
  ).toString("base64");
  const options: RequestOptions = {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Accept-Encoding": "identity",
      Authorization: `Basic ${authorization}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Content-Length": body.length,
      "User-Agent": "audit-web/1.0",
    },
    timeout: REQUEST_TIMEOUT_MS,
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const succeed = (value: HttpResponse) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const onResponse = (response: IncomingMessage) => {
      const chunks: Buffer[] = [];
      let size = 0;

      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          response.destroy(new Error("OPNsense response too large"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        succeed({
          status: response.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
      response.on("error", fail);
    };

    const request =
      url.protocol === "https:"
        ? httpsRequest(
            url,
            { ...options, rejectUnauthorized: config.verifyTls },
            onResponse,
          )
        : httpRequest(url, options, onResponse);

    request.on("timeout", () => {
      request.destroy(new Error("OPNsense API request timed out"));
    });
    request.on("error", fail);
    request.end(body);
  });
}

export function classifyDisconnectPayload(
  payload: unknown,
): OpnsenseDisconnectStatus {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new HttpError(502, "OPNsense API 返回了无法识别的下线响应");
  }

  const record = payload as Record<string, unknown>;
  const terminateCause =
    typeof record.terminateCause === "string" ? record.terminateCause : "";

  if (terminateCause === "UNKNOWN") {
    return "already_offline";
  }
  if (terminateCause) {
    return "disconnected";
  }

  // Some builds may omit terminateCause but still return the removed client
  // record. Do not report success for the controller's `Illegal response`
  // object, which has neither field.
  if (
    typeof record.sessionid === "string" ||
    typeof record.sessionId === "string"
  ) {
    return "disconnected";
  }

  throw new HttpError(502, "OPNsense 未确认会话下线结果");
}

/**
 * Disconnect exactly one OPNsense portal session. `sessionId` comes from the
 * ClickHouse `auth_sessions_current` row, so an IP-scoped request first maps
 * the IP to its current session IDs server-side.
 */
export async function disconnectCaptivePortalSession(
  sessionId: string,
  config: OpnsenseApiConfig,
): Promise<OpnsenseDisconnectStatus> {
  const session = sessionId.trim();
  if (!session) {
    throw new HttpError(502, "会话 ID 为空，无法下线");
  }

  const url = buildDisconnectUrl(config);
  const form = new URLSearchParams({ sessionId: session }).toString();

  let response: HttpResponse;
  try {
    response = await postForm(url, form, config);
  } catch (error) {
    throw new HttpError(
      502,
      `无法连接 OPNsense：${describeRequestError(error)}`,
    );
  }

  if (response.status === 401 || response.status === 403) {
    throw new HttpError(
      502,
      `OPNsense 拒绝 API 凭据（HTTP ${response.status}）`,
    );
  }
  if (response.status >= 300 && response.status < 400) {
    throw new HttpError(502, "OPNsense 返回重定向，请检查 OPNsense 地址");
  }
  if (response.status < 200 || response.status >= 300) {
    throw new HttpError(502, `OPNsense API 返回 HTTP ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(response.body);
  } catch {
    throw new HttpError(502, "OPNsense API 返回非 JSON 响应");
  }

  return classifyDisconnectPayload(payload);
}
