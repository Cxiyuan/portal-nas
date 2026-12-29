"use client";

import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface LiveIndicatorProps {
  lastUpdatedAt: Date | null;
  refreshing?: boolean;
  paused?: boolean;
  intervalMs?: number;
}

export function LiveIndicator({
  lastUpdatedAt,
  refreshing = false,
  paused = false,
  intervalMs,
}: LiveIndicatorProps) {
  const seconds = intervalMs ? Math.max(1, Math.round(intervalMs / 1000)) : null;
  const time = lastUpdatedAt
    ? lastUpdatedAt.toLocaleTimeString("zh-CN", {
        hour12: false,
        hourCycle: "h23",
        timeZone: "Asia/Shanghai",
      })
    : "等待数据";

  return (
    <Badge
      variant="outline"
      className="gap-1.5 font-normal"
      title={
        paused
          ? "存在未保存的修改，自动同步已暂停"
          : seconds
            ? `每 ${seconds} 秒自动同步；页面切到后台时暂停`
            : "自动同步"
      }
    >
      <span
        className={cn(
          "size-1.5 rounded-full",
          paused
            ? "bg-muted-foreground"
            : refreshing
              ? "animate-pulse bg-success"
              : "bg-success",
        )}
      />
      {paused ? "自动同步暂停" : "实时同步"}
      <span className="text-muted-foreground tabular-nums">{time}</span>
    </Badge>
  );
}
