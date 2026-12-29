import type { EventType } from "./types";

export const EVENT_TYPES: EventType[] = ["dns", "tls", "http", "quic"];

export const EVENT_SHORT_LABELS: Record<EventType, string> = {
  dns: "DNS",
  tls: "TLS",
  http: "HTTP",
  quic: "QUIC",
};

export const EVENT_LABELS: Record<EventType, string> = {
  dns: "DNS 查询",
  tls: "TLS 连接",
  http: "HTTP 请求",
  quic: "QUIC 连接",
};

export const EVENT_COLORS: Record<EventType, string> = {
  dns: "hsl(var(--chart-1))",
  tls: "hsl(var(--chart-2))",
  http: "hsl(var(--chart-3))",
  quic: "hsl(var(--chart-4))",
};

export const EVENT_BADGE_CLASSES: Record<EventType, string> = {
  dns: "border-chart-1/30 bg-chart-1/10 text-chart-1",
  tls: "border-chart-2/30 bg-chart-2/10 text-chart-2",
  http: "border-chart-3/30 bg-chart-3/10 text-chart-3",
  quic: "border-chart-4/30 bg-chart-4/10 text-chart-4",
};

export function isEventType(value: string | null | undefined): value is EventType {
  return value === "dns" || value === "tls" || value === "http" || value === "quic";
}

export function eventBadgeClass(value: string): string {
  return isEventType(value)
    ? EVENT_BADGE_CLASSES[value]
    : "border-border bg-muted text-muted-foreground";
}

export function emptyEventCounts(): Record<EventType, number> {
  return { dns: 0, tls: 0, http: 0, quic: 0 };
}
