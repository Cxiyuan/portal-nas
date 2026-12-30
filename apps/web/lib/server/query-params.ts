import type { EventType } from "../types";
import { resolveRange, type ResolvedRange } from "../ranges";
import {
  eventsQuerySchema,
  overviewQuerySchema,
  sessionsQuerySchema,
} from "../validation";
import type { EventFilters } from "./queries/events";
import type { SessionFilters } from "./queries/sessions";

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string> {
  return Object.fromEntries(searchParams.entries());
}

export interface ParsedEventQuery {
  filters: EventFilters;
  page: number;
  pageSize: number;
  order: "asc" | "desc";
  range: ResolvedRange;
}

export function parseEventQuery(searchParams: URLSearchParams): ParsedEventQuery {
  const parsed = eventsQuerySchema.parse(searchParamsToObject(searchParams));
  const range = resolveRange(parsed, "24h");

  return {
    filters: {
      fromSql: range.fromSql,
      toSql: range.toSql,
      fromMs: range.from.getTime(),
      toMs: range.to.getTime(),
      type: parsed.type as EventType | undefined,
      account: parsed.account,
      ip: parsed.ip,
      serverIp: parsed.serverIp,
      domain: parsed.domain,
      q: parsed.q,
      identity: parsed.identity,
    },
    page: parsed.page,
    pageSize: parsed.pageSize,
    order: parsed.order,
    range,
  };
}

export interface ParsedSessionQuery {
  filters: SessionFilters;
  page: number;
  pageSize: number;
  range: ResolvedRange | null;
}

export function parseSessionQuery(
  searchParams: URLSearchParams,
): ParsedSessionQuery {
  const parsed = sessionsQuerySchema.parse(searchParamsToObject(searchParams));
  const hasTime = Boolean(parsed.range || parsed.from || parsed.to);
  const range = hasTime ? resolveRange(parsed, "7d") : null;

  return {
    filters: {
      state: parsed.state,
      account: parsed.account,
      ip: parsed.ip,
      fromSql: range?.fromSql,
      toSql: range?.toSql,
    },
    page: parsed.page,
    pageSize: parsed.pageSize,
    range,
  };
}

export function parseOverviewQuery(
  searchParams: URLSearchParams,
): ResolvedRange {
  const parsed = overviewQuerySchema.parse(searchParamsToObject(searchParams));
  return resolveRange(parsed, "24h");
}
