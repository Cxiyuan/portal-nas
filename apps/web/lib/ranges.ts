import { HttpError } from "./server/http";

export interface TimeRangeInput {
  range?: string;
  from?: string;
  to?: string;
}

export interface ResolvedRange {
  from: Date;
  to: Date;
  fromSql: string;
  toSql: string;
  fromIso: string;
  toIso: string;
  spanMs: number;
}

const MAX_SPAN_MS = 366 * 86400000;

const UNIT_MS: Record<string, number> = {
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

export function durationMsFromRange(range: string): number {
  const match = /^(\d{1,3})([mhd])$/.exec(range);
  if (!match) {
    throw new HttpError(400, "时间范围格式无效");
  }
  const amount = Number(match[1]);
  const unit = match[2];
  const duration = amount * (UNIT_MS[unit] ?? 0);
  if (!Number.isFinite(duration) || duration < 60_000 || duration > MAX_SPAN_MS) {
    throw new HttpError(400, "时间范围超出允许区间");
  }
  return duration;
}

function parseDateInput(raw: string, label: string): Date {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new HttpError(400, `${label}时间格式无效`);
  }
  return date;
}

export function sqlUtc(date: Date): string {
  return date.toISOString().slice(0, 23).replace("T", " ");
}

export function resolveRange(
  input: TimeRangeInput,
  defaultRange = "24h",
): ResolvedRange {
  const now = new Date();
  const to = input.to ? parseDateInput(input.to, "结束") : now;
  const from = input.from
    ? parseDateInput(input.from, "开始")
    : new Date(to.getTime() - durationMsFromRange(input.range ?? defaultRange));

  const spanMs = to.getTime() - from.getTime();
  if (!(from.getTime() < to.getTime())) {
    throw new HttpError(400, "开始时间必须早于结束时间");
  }
  if (spanMs > MAX_SPAN_MS) {
    throw new HttpError(400, "查询时间范围不能超过 366 天");
  }

  return {
    from,
    to,
    fromSql: sqlUtc(from),
    toSql: sqlUtc(to),
    fromIso: from.toISOString(),
    toIso: to.toISOString(),
    spanMs,
  };
}
