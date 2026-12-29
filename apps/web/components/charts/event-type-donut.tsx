"use client";

import { Cell, Pie, PieChart } from "recharts";

import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import {
  EVENT_COLORS,
  EVENT_LABELS,
  EVENT_SHORT_LABELS,
  EVENT_TYPES,
} from "@/lib/event-meta";
import { formatNumber } from "@/lib/format";
import type { EventType } from "@/lib/types";

const chartConfig = {
  dns: { label: "DNS", color: EVENT_COLORS.dns },
  tls: { label: "TLS", color: EVENT_COLORS.tls },
  http: { label: "HTTP", color: EVENT_COLORS.http },
  quic: { label: "QUIC", color: EVENT_COLORS.quic },
} satisfies ChartConfig;

export function EventTypeDonut({
  counts,
}: {
  counts: Record<EventType, number>;
}) {
  const data = EVENT_TYPES.map((type) => ({
    type,
    name: EVENT_SHORT_LABELS[type],
    value: counts[type],
    fill: EVENT_COLORS[type],
  }));
  const total = data.reduce((sum, item) => sum + item.value, 0);

  if (total === 0) {
    return (
      <Empty className="h-[220px] border">
        <EmptyHeader>
          <EmptyTitle>当前时间范围内暂无事件</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="grid items-center gap-5 sm:grid-cols-[190px_1fr]">
      <div className="relative mx-auto size-[190px]">
        <ChartContainer
          config={chartConfig}
          className="aspect-square size-full"
        >
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="name"
              innerRadius={58}
              outerRadius={84}
              paddingAngle={2}
              strokeWidth={0}
              isAnimationActive={false}
            >
              {data.map((item) => (
                <Cell key={item.type} fill={item.fill} />
              ))}
            </Pie>
            <ChartTooltip
              cursor={false}
              content={<ChartTooltipContent nameKey="name" />}
            />
          </PieChart>
        </ChartContainer>
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="text-center">
            <p className="text-2xl font-semibold tracking-tight text-foreground">
              {formatNumber(total)}
            </p>
            <p className="text-xs text-muted-foreground">事件总数</p>
          </div>
        </div>
      </div>
      <div className="flex flex-col gap-3">
        {data.map((item) => (
          <div
            key={item.type}
            className="flex items-center justify-between gap-3"
          >
            <div className="flex min-w-0 items-center gap-2">
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: item.fill }}
              />
              <span className="truncate text-sm text-foreground">
                {EVENT_LABELS[item.type]}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <span className="text-sm font-medium tabular-nums">
                {formatNumber(item.value)}
              </span>
              <span className="w-11 text-right text-xs text-muted-foreground">
                {((item.value / total) * 100).toFixed(1)}%
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
