"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";

import { EmptyState } from "@/components/states";
import { formatNumber } from "@/lib/format";
import { cn } from "@/lib/utils";

interface TopTargetListProps {
  items: Array<{ label: string; count: number }>;
  maxCount: number;
  icon: LucideIcon;
  emptyTitle: string;
  emptyDescription: string;
  /**
   * Which events filter the card drills into: `domain` for host/SNI, or
   * `serverIp` for the Top IP card (the events view now exposes server_ip).
   */
  filterParam: "domain" | "serverIp";
  /** Dashboard range carried into the events page, e.g. 24h. */
  range?: string;
  barClassName?: string;
}

export function TopTargetList({
  items,
  maxCount,
  icon: Icon,
  emptyTitle,
  emptyDescription,
  filterParam,
  range,
  barClassName = "bg-primary",
}: TopTargetListProps) {
  if (items.length === 0) {
    return (
      <EmptyState
        title={emptyTitle}
        description={emptyDescription}
        icon={Icon}
        className="border-0 p-0 py-9 md:p-0"
      />
    );
  }

  const hrefFor = (label: string): string => {
    const params = new URLSearchParams({ [filterParam]: label });
    if (range) params.set("range", range);
    return `/events?${params.toString()}`;
  };

  return (
    <div className="flex flex-col gap-3">
      {items.map((item, index) => (
        <Link
          key={item.label}
          href={hrefFor(item.label)}
          className="group flex flex-col gap-2 rounded-lg p-2 transition-colors hover:bg-accent"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded bg-muted text-[10px] font-semibold text-muted-foreground">
                {index + 1}
              </span>
              <span
                className="truncate text-sm text-foreground group-hover:text-primary"
                title={item.label}
              >
                {item.label}
              </span>
            </div>
            <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground">
              {formatNumber(item.count)}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div
              className={cn("h-full rounded-full", barClassName)}
              style={{
                width: `${
                  maxCount > 0
                    ? Math.max(4, (item.count / maxCount) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </Link>
      ))}
    </div>
  );
}
