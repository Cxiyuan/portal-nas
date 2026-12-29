"use client";

import { useId, useMemo } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  XAxis,
  YAxis,
} from "recharts";

import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { EVENT_COLORS } from "@/lib/event-meta";
import {
  formatChartTime,
  formatCompactNumber,
} from "@/lib/format";
import type { TrendPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

interface EventTrendChartProps {
  data: TrendPoint[];
  height?: number;
  className?: string;
}

const chartConfig = {
  dns: { label: "DNS", color: EVENT_COLORS.dns },
  tls: { label: "TLS", color: EVENT_COLORS.tls },
  http: { label: "HTTP", color: EVENT_COLORS.http },
  quic: { label: "QUIC", color: EVENT_COLORS.quic },
} satisfies ChartConfig;

export function EventTrendChart({
  data,
  height = 280,
  className,
}: EventTrendChartProps) {
  const gradientId = useId().replace(/:/g, "");
  const rows = useMemo(() => {
    const spanMs =
      data.length > 1
        ? new Date(data[data.length - 1].time).getTime() -
          new Date(data[0].time).getTime()
        : 0;
    return data.map((point) => ({
      ...point,
      label: formatChartTime(point.time, spanMs),
    }));
  }, [data]);

  const isEmpty = data.every(
    (point) => point.dns + point.tls + point.http + point.quic === 0,
  );

  return (
    <div
      className={cn("relative", className)}
      style={{ height }}
      role="img"
      aria-label="按时间统计的 DNS、TLS、HTTP 与 QUIC 事件趋势"
    >
      {isEmpty ? (
        <Empty className="h-full border">
          <EmptyHeader>
            <EmptyTitle>当前时间范围内暂无事件</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <ChartContainer
          config={chartConfig}
          className="aspect-auto size-full"
        >
          <AreaChart
            data={rows}
            margin={{ top: 8, right: 12, left: -10, bottom: 0 }}
          >
            <defs>
              {(["dns", "tls", "http", "quic"] as const).map((type) => (
                <linearGradient
                  key={type}
                  id={`${gradientId}-${type}`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop
                    offset="0%"
                    stopColor={`var(--color-${type})`}
                    stopOpacity={0.28}
                  />
                  <stop
                    offset="100%"
                    stopColor={`var(--color-${type})`}
                    stopOpacity={0.02}
                  />
                </linearGradient>
              ))}
            </defs>
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="hsl(var(--border))"
            />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              minTickGap={28}
              tick={{ fontSize: 11 }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={48}
              allowDecimals={false}
              tick={{ fontSize: 11 }}
              tickFormatter={(value) => formatCompactNumber(Number(value))}
            />
            <ChartTooltip
              cursor={false}
              content={<ChartTooltipContent indicator="line" />}
            />
            <ChartLegend content={<ChartLegendContent />} />
            <Area
              type="monotone"
              dataKey="dns"
              name="DNS"
              stackId="1"
              stroke="var(--color-dns)"
              strokeWidth={2}
              fill={`url(#${gradientId}-dns)`}
              dot={false}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="tls"
              name="TLS"
              stackId="1"
              stroke="var(--color-tls)"
              strokeWidth={2}
              fill={`url(#${gradientId}-tls)`}
              dot={false}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="http"
              name="HTTP"
              stackId="1"
              stroke="var(--color-http)"
              strokeWidth={2}
              fill={`url(#${gradientId}-http)`}
              dot={false}
              isAnimationActive={false}
            />
            <Area
              type="monotone"
              dataKey="quic"
              name="QUIC"
              stackId="1"
              stroke="var(--color-quic)"
              strokeWidth={2}
              fill={`url(#${gradientId}-quic)`}
              dot={false}
              isAnimationActive={false}
            />
          </AreaChart>
        </ChartContainer>
      )}
    </div>
  );
}
