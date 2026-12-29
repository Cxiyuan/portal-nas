const DISPLAY_TIME_ZONE = "Asia/Shanghai";

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: DISPLAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const numberFormatter = new Intl.NumberFormat("zh-CN");

type DateParts = {
  year?: string;
  month?: string;
  day?: string;
  hour?: string;
  minute?: string;
  second?: string;
};

function partsOf(value: string | number | Date): DateParts | null {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const result: DateParts = {};
  for (const part of dateTimeFormatter.formatToParts(date)) {
    if (part.type === "literal") continue;
    if (
      part.type === "year" ||
      part.type === "month" ||
      part.type === "day" ||
      part.type === "hour" ||
      part.type === "minute" ||
      part.type === "second"
    ) {
      result[part.type] = part.value;
    }
  }

  return result.year && result.month && result.day ? result : null;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const p = partsOf(value);
  if (!p) return "—";
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const p = partsOf(value);
  if (!p) return "—";
  return `${p.year}-${p.month}-${p.day}`;
}

export function formatTime(value?: string | null): string {
  if (!value) return "—";
  const p = partsOf(value);
  if (!p) return "—";
  return `${p.hour}:${p.minute}`;
}

export function formatChartTime(iso: string, spanMs: number): string {
  const p = partsOf(iso);
  if (!p) return iso;
  if (spanMs >= 8 * 86400000) return `${p.month}-${p.day}`;
  if (spanMs >= 12 * 3600000) {
    return `${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }
  return `${p.hour}:${p.minute}`;
}

export function formatRelative(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  const diff = Date.now() - date.getTime();
  if (diff < 0) return formatDateTime(value);
  if (diff < 45_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) {
    return `${Math.max(1, Math.floor(diff / 3_600_000))} 小时前`;
  }
  if (diff < 7 * 86_400_000) {
    return `${Math.max(1, Math.floor(diff / 86_400_000))} 天前`;
  }
  return formatDateTime(value);
}

export function formatNumber(
  value: number | string | null | undefined,
): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return numberFormatter.format(n);
}

export function formatCompactNumber(
  value: number | string | null | undefined,
): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) < 1000) return String(n);
  if (Math.abs(n) < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(1)}m`;
}

export function formatBytes(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const bytes = Number(value);
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB", "PB"];
  let size = bytes / 1024;
  let unitIndex = 0;
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  return `${size.toFixed(size >= 100 ? 0 : size >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

function durationSeconds(seconds: number): string {
  if (seconds < 60) return "不足 1 分钟";
  const days = Math.floor(seconds / 86400);
  let rest = seconds % 86400;
  const hours = Math.floor(rest / 3600);
  rest %= 3600;
  const minutes = Math.floor(rest / 60);

  const parts: string[] = [];
  if (days > 0) parts.push(`${days} 天`);
  if (hours > 0) parts.push(`${hours} 小时`);
  if (days === 0 && minutes > 0) parts.push(`${minutes} 分钟`);
  return parts.join(" ") || "不足 1 分钟";
}

export function formatDuration(
  start: string,
  end: string | null,
): string {
  const startMs = new Date(start).getTime();
  const endMs = end ? new Date(end).getTime() : Date.now();
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "—";
  return durationSeconds(Math.max(0, Math.floor((endMs - startMs) / 1000)));
}

export function formatSeconds(
  value: number | string | null | undefined,
): string {
  if (value === null || value === undefined || value === "") return "不限制";
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "不限制";
  return durationSeconds(n);
}

export function roleLabel(role: string): string {
  if (role === "admin") return "系统管理员";
  if (role === "auditor") return "审计员";
  return role;
}

export function principalTypeLabel(type: string): string {
  if (type === "device") return "设备";
  if (type === "user") return "用户";
  return type || "—";
}

export function authMethodLabel(method: string): string {
  const key = method.toLowerCase();
  const labels: Record<string, string> = {
    radius: "RADIUS",
    ldap: "LDAP",
    api: "API",
    mac: "MAC",
    mab: "MAB",
    local: "本地",
  };
  return labels[key] ?? (method || "—");
}

