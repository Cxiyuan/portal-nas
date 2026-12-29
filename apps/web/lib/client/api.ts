import type { ApiErrorPayload } from "../types";

export function buildQuery(
  params: Record<string, string | number | boolean | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `?${query}` : "";
}

async function readError(response: Response): Promise<string> {
  const payload = (await response
    .json()
    .catch(() => null)) as Partial<ApiErrorPayload> | null;
  const message = payload?.error ?? `请求失败（HTTP ${response.status}）`;
  if (payload?.details && payload.details.length > 0) {
    return `${message}：${payload.details.join("；")}`;
  }
  return message;
}

export async function apiFetch<T>(
  input: string,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  headers.set("Accept", "application/json");

  const response = await fetch(input, {
    ...init,
    headers,
    cache: "no-store",
  });

  if (response.status === 401 && !window.location.pathname.startsWith("/login")) {
    window.location.assign("/login");
    throw new Error("登录状态已过期");
  }

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  return (await response.json()) as T;
}

export async function downloadCsv(
  url: string,
  fallbackFilename: string,
): Promise<{ truncated: boolean }> {
  const response = await fetch(url, { cache: "no-store" });

  if (response.status === 401) {
    window.location.assign("/login");
    throw new Error("登录状态已过期");
  }

  if (!response.ok) {
    throw new Error(await readError(response));
  }

  const blob = await response.blob();
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] ?? fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(objectUrl);
  return {
    truncated: response.headers.get("X-Result-Truncated") === "true",
  };
}

/**
 * datetime-local values from the UI are interpreted as Beijing time
 * regardless of the browser timezone, matching every other displayed time.
 */
export function beijingInputToIso(
  value: string | null | undefined,
): string | undefined {
  if (!value) return undefined;
  const withSeconds = value.length === 16 ? `${value}:00` : value;
  const date = new Date(`${withSeconds}+08:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}
