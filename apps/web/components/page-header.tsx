import type { ReactNode } from "react";

import { LiveIndicator } from "@/components/live-indicator";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  title: string;
  description?: string;
  eyebrow?: string;
  actions?: ReactNode;
  live?: {
    lastUpdatedAt: Date | null;
    refreshing?: boolean;
    paused?: boolean;
    intervalMs?: number;
  };
  className?: string;
}

export function PageHeader({
  title,
  description,
  eyebrow = "审计工作台",
  actions,
  live,
  className,
}: PageHeaderProps) {
  return (
    <div
      className={cn(
        "flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between",
        className,
      )}
    >
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">
          {eyebrow}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground md:text-3xl">
          {title}
        </h1>
        {description ? (
          <p className="max-w-3xl text-sm leading-6 text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {actions || live ? (
        <div className="flex flex-wrap items-center gap-2">
          {live ? <LiveIndicator {...live} /> : null}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
