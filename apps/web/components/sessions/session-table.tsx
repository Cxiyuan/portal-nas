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
  authMethodLabel,
  formatBytes,
  formatDateTime,
  formatDuration,
  formatRelative,
} from "@/lib/format";
import type { SessionItem } from "@/lib/types";

export function SessionTable({
  items,
  emptyState,
}: {
  items: SessionItem[];
  emptyState?: ReactNode;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>账号 / 会话</TableHead>
          <TableHead>客户端</TableHead>
          <TableHead className="hidden md:table-cell">开始时间</TableHead>
          <TableHead>结束时间</TableHead>
          <TableHead className="hidden lg:table-cell">时长</TableHead>
          <TableHead className="hidden xl:table-cell">流量</TableHead>
          <TableHead>认证方式</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="p-0">
              {emptyState ?? (
                <Empty className="border-0">
                  <EmptyHeader>
                    <EmptyTitle>暂无会话数据</EmptyTitle>
                  </EmptyHeader>
                </Empty>
              )}
            </TableCell>
          </TableRow>
        ) : (
          items.map((item) => {
            const account = item.account?.trim();
            const isDevice = item.principalType === "device";
            return (
              <TableRow key={`${item.sessionId}-${item.ip}`}>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    {account ? (
                      <Link
                        href={`/accounts/${encodeURIComponent(account)}`}
                        className="text-sm font-medium text-primary hover:underline"
                      >
                        {account}
                      </Link>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <Badge variant={isDevice ? "secondary" : "outline"}>
                          {isDevice ? "设备" : "未关联"}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          未关联账号
                        </span>
                      </div>
                    )}
                    <div className="flex items-center gap-1 text-[10px] text-muted-foreground">
                      <span
                        className="max-w-[160px] truncate font-mono"
                        title={item.sessionId}
                      >
                        {item.sessionId || "—"}
                      </span>
                      {item.sessionId ? (
                        <CopyButton
                          value={item.sessionId}
                          label="复制会话 ID"
                        />
                      ) : null}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-0.5">
                    <p className="font-mono text-xs text-foreground">
                      {item.ip || "—"}
                    </p>
                    <p className="max-w-[160px] truncate font-mono text-[10px] text-muted-foreground">
                      {item.mac || "无 MAC"}
                    </p>
                  </div>
                </TableCell>
                <TableCell className="hidden md:table-cell">
                  <div className="text-xs">
                    <p className="whitespace-nowrap">
                      {formatDateTime(item.start)}
                    </p>
                    <p className="mt-0.5 text-[10px] text-muted-foreground">
                      {formatRelative(item.start)}
                    </p>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    {item.end ? (
                      <p className="whitespace-nowrap text-xs">
                        {formatDateTime(item.end)}
                      </p>
                    ) : (
                      <Badge variant="success" className="gap-1">
                        <span className="size-1.5 rounded-full bg-current" />
                        在线
                      </Badge>
                    )}
                    {item.end && item.endReason ? (
                      <p
                        className="max-w-[140px] truncate text-[10px] text-muted-foreground"
                        title={item.endReason}
                      >
                        {item.endReason}
                      </p>
                    ) : null}
                  </div>
                </TableCell>
                <TableCell className="hidden lg:table-cell">
                  <span className="text-xs text-muted-foreground">
                    {formatDuration(item.start, item.end)}
                  </span>
                </TableCell>
                <TableCell className="hidden xl:table-cell">
                  <div className="flex flex-col gap-0.5 text-[11px] tabular-nums">
                    <span>↑ {formatBytes(item.bytesIn)}</span>
                    <span className="text-muted-foreground">
                      ↓ {formatBytes(item.bytesOut)}
                    </span>
                  </div>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <Badge variant="outline" className="w-fit">
                      {authMethodLabel(item.authMethod)}
                    </Badge>
                    <p
                      className="max-w-[120px] truncate text-[10px] text-muted-foreground"
                      title={`NAS ${item.nasId || "—"} · 区域 ${item.zone}`}
                    >
                      {item.nasId || "—"}
                    </p>
                  </div>
                </TableCell>
              </TableRow>
            );
          })
        )}
      </TableBody>
    </Table>
  );
}
