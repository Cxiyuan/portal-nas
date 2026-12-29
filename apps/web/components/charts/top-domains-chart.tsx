"use client";

import {
  Bar,
  BarChart,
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
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import type { DomainCount } from "@/lib/types";
import { truncate } from "@/lib/utils";

const chartConfig = {
  count: { label: "成功访问数", color: "hsl(var(--chart-1))" },
} satisfies ChartConfig;

export function TopDomainsChart({
  data,
  height,
}: {
  data: DomainCount[];
  height?: number;
}) {
  if (data.length === 0) {
    return (
      <Empty className="h-[220px] border">
        <EmptyHeader>
          <EmptyTitle>当前时间范围内暂无域名数据</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }

  const chartHeight = height ?? Math.max(230, data.length * 36 + 28);

  return (
    <div style={{ height: chartHeight }}>
      <ChartContainer
        config={chartConfig}
        className="aspect-auto size-full"
      >
        <BarChart
          data={data}
          layout="vertical"
          margin={{ top: 4, right: 28, left: 8, bottom: 4 }}
        >
          <CartesianGrid
            horizontal={false}
            strokeDasharray="3 3"
            stroke="hsl(var(--border))"
          />
          <XAxis type="number" hide />
          <YAxis
            type="category"
            dataKey="domain"
            width={156}
            tickLine={false}
            axisLine={false}
            tick={{ fontSize: 11 }}
            tickFormatter={(value) => truncate(String(value), 28)}
          />
          <ChartTooltip
            cursor={false}
            content={<ChartTooltipContent hideLabel />}
          />
          <Bar
            isAnimationActive={false}
            dataKey="count"
            name="成功访问数"
            fill="var(--color-count)"
            radius={4}
            barSize={16}
          />
        </BarChart>
      </ChartContainer>
    </div>
  );
}
