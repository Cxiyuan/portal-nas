"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { CopyButton } from "@/components/copy-button";
import { Badge } from "@/components/ui/badge";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  EVENT_SHORT_LABELS,
  eventBadgeClass,
} from "@/lib/event-meta";
import { formatDateTime } from "@/lib/format";
import type { EventItem } from "@/lib/types";
import { cn } from "@/lib/utils";

export function EventsTable({
  items,
  emptyState,
}: {
  items: EventItem[];
  emptyState?: ReactNode;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>时间</TableHead>
          <TableHead>类型</TableHead>
          <TableHead>账号</TableHead>
          <TableHead>来源 IP</TableHead>
          <TableHead>域名 / 主机</TableHead>
          <TableHead className="hidden lg:table-cell">目标 / 请求</TableHead>
          <TableHead className="hidden xl:table-cell">详情</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="p-0">
              {emptyState ?? (
                <Empty className="border-0">
                  <EmptyHeader>
                    <EmptyTitle>暂无事件数据</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )}
            </TableCell>
          </TableRow>
        ) : (
          items.map((item, index) => (
            <TableRow key={`${item.uid}-${item.ts}-${index}`}>
              <TableCell>
                <div className="flex flex-col gap-0.5">
                  <p className="whitespace-nowrap text-xs">
                    {formatDateTime(item.ts)}
                  </p>
                  <div className="flex items-center gap-0.5 text-[10px] text-muted-foreground">
                    <span
                      className="max-w-[100px] truncate font-mono"
                      title={item.uid}
                    >
                      {item.uid || "—"}
                    </span>
                    {item.uid ? (
                      <CopyButton value={item.uid} label="复制 UID" />
                    ) : null}
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <Badge
                  variant="outline"
                  className={cn("w-fit", eventBadgeClass(item.type))}
                >
                  {EVENT_SHORT_LABELS[item.type]}
                </Badge>
              </TableCell>
              <TableCell>
                {item.account ? (
                  <Link
                    href={`/accounts/${encodeURIComponent(item.account)}`}
                    className="text-sm font-medium text-primary hover:underline"
                  >
                    {item.account}
                  </Link>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className="text-muted-foreground"
                    >
                      未关联
                    </Badge>
                    {item.principalType === "device" ? (
                      <span className="text-[10px] text-muted-foreground">
                        设备
                      </span>
                    ) : null}
                  </div>
                )}
              </TableCell>
              <TableCell>
                <span className="font-mono text-xs">{item.ip || "—"}</span>
              </TableCell>
              <TableCell>
                <p
                  className="max-w-[220px] truncate text-xs font-medium"
                  title={item.host}
                >
                  {item.host || "—"}
                </p>
                {item.serverIp ? (
                  <p
                    className="max-w-[220px] truncate font-mono text-[10px] text-muted-foreground"
                    title={`目标 IP ${item.serverIp}`}
                  >
                    → {item.serverIp}
                  </p>
                ) : null}
              </TableCell>
              <TableCell className="hidden lg:table-cell">
                <p
                  className="max-w-[280px] truncate text-xs text-muted-foreground"
                  title={item.target}
                >
                  {item.target || "—"}
                </p>
              </TableCell>
              <TableCell className="hidden xl:table-cell">
                <p
                  className="max-w-[280px] truncate text-xs text-muted-foreground"
                  title={item.detail}
                >
                  {item.detail || "—"}
                </p>
              </TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
