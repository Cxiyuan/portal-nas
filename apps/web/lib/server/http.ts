import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";

export class HttpError extends Error {
  readonly status: number;
  readonly details?: string[];

  constructor(status: number, message: string, details?: string[]) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.details = details;
  }
}

export function jsonError(
  message: string,
  status = 400,
  details?: string[],
): NextResponse {
  return NextResponse.json(
    { error: message, ...(details && details.length > 0 ? { details } : {}) },
    { status },
  );
}

export function handleRouteError(error: unknown): NextResponse {
  if (error instanceof HttpError) {
    return jsonError(error.message, error.status, error.details);
  }

  if (error instanceof ZodError) {
    const details = error.issues.map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    });
    return jsonError("请求参数无效", 400, details);
  }

  const record =
    error && typeof error === "object"
      ? (error as { code?: unknown; type?: unknown })
      : null;
  if (
    record &&
    (String(record.code) === "241" ||
      record.type === "MEMORY_LIMIT_EXCEEDED")
  ) {
    console.warn("[api] clickhouse memory limit exceeded (code 241)");
    return jsonError("查询范围过大，请缩小时间范围", 503);
  }

  console.error("[api] unhandled error", error);
  return jsonError("服务器内部错误，请稍后再试", 500);
}

export function assertSameOrigin(request: NextRequest): void {
  const origin = request.headers.get("origin");
  if (!origin) return;

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw new HttpError(403, "请求来源无效");
  }

  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!host) return;
  if (originHost !== host) {
    throw new HttpError(403, "拒绝跨站请求");
  }
}

export async function readJson(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, "请求体必须是有效的 JSON");
  }
}
