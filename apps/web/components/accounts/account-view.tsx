"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  FileText,
  Globe2,
  Lock,
  MonitorSmartphone,
  Network,
  RefreshCw,
  Zap,
} from "lucide-react";

import { AccountOnlineCard } from "@/components/accounts/account-online-card";
import { EventTrendChart } from "@/components/charts/event-trend-chart";
import { TopDomainsChart } from "@/components/charts/top-domains-chart";
import { CopyButton } from "@/components/copy-button";
import { PageHeader } from "@/components/page-header";
import { SessionTable } from "@/components/sessions/session-table";
import { EmptyState, ErrorState } from "@/components/states";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApi } from "@/hooks/use-api";
import { buildQuery } from "@/lib/client/api";
import {
  formatDateTime,
  formatNumber,
  formatRelative,
} from "@/lib/format";
import { RANGE_OPTIONS, rangeLabel } from "@/lib/range-options";
import type { AccountDetailResponse, Role } from "@/lib/types";
import { initials } from "@/lib/utils";

export function AccountView({
  account,
  role,
}: {
  account: string;
  role: Role;
}) {
  const [range, setRange] = useState("7d");
  const url = useMemo(
    () =>
      `/api/accounts/${encodeURIComponent(account)}${buildQuery({ range })}`,
    [account, range],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<AccountDetailResponse>(url, { refreshIntervalMs: 10_000 });
  const rangeText = rangeLabel(range);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="账号详情"
        eyebrow="账号审计"
        live={{ lastUpdatedAt, refreshing, intervalMs: 10_000 }}
        actions={
          <>
            <Select value={range} onValueChange={setRange}>
              <SelectTrigger
                className="h-9 w-[142px] bg-card"
                aria-label="统计时间范围"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {RANGE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/events?account=${encodeURIComponent(account)}`}>
                查看事件
                <ArrowUpRight data-icon="inline-end" />
              </Link>
            </Button>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/sessions?account=${encodeURIComponent(account)}`}>
                查看会话
                <ArrowUpRight data-icon="inline-end" />
              </Link>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={refresh}
              disabled={loading}
            >
              {loading ? <Spinner data-icon /> : <RefreshCw data-icon />}
              刷新
            </Button>
          </>
        }
      />

      {error && !data ? <ErrorState message={error} onRetry={refresh} /> : null}

      {!data && !error ? (
        <div className="flex flex-col gap-6">
          <Skeleton className="h-[132px] rounded-xl" />
          <Skeleton className="h-[220px] rounded-xl" />
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-[118px] rounded-xl" />
            ))}
          </div>
          <div className="grid gap-4 xl:grid-cols-7">
            <Skeleton className="h-[360px] rounded-xl xl:col-span-4" />
            <Skeleton className="h-[360px] rounded-xl xl:col-span-3" />
          </div>
        </div>
      ) : null}

      {data ? (
        <>
          {error ? <ErrorState message={error} onRetry={refresh} /> : null}

          <Card className="overflow-hidden border-sidebar-border bg-sidebar text-sidebar-foreground">
            <CardHeader className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
              <div className="flex items-center gap-4">
                <Avatar className="size-14 rounded-2xl">
                  <AvatarFallback className="rounded-2xl bg-sidebar-primary text-xl font-semibold text-sidebar-primary-foreground">
                    {initials(account)}
                  </AvatarFallback>
                </Avatar>
                <div className="flex min-w-0 flex-col gap-1">
                  <CardTitle className="truncate text-2xl font-semibold tracking-tight text-sidebar-foreground">
                    {account}
                  </CardTitle>
                  <p className="text-xs text-sidebar-foreground/60">
                    {rangeText} · {formatDateTime(data.range.from)} 至{" "}
                    {formatDateTime(data.range.to)}
                  </p>
                </div>
              </div>
              <Badge
                variant="outline"
                className="w-fit border-sidebar-border text-sidebar-foreground"
              >
                {rangeText}
              </Badge>
            </CardHeader>
            <CardContent className="grid grid-cols-3 gap-5 sm:gap-8 md:max-w-md">
              <div>
                <p className="text-xs uppercase tracking-wide text-sidebar-foreground/60">
                  事件
                </p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {formatNumber(data.totals.events)}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-sidebar-foreground/60">
                  会话
                </p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {formatNumber(data.totals.sessions)}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-sidebar-foreground/60">
                  活跃 IP
                </p>
                <p className="mt-1 text-xl font-semibold tabular-nums">
                  {formatNumber(data.ips.length)}
                </p>
              </div>
            </CardContent>
          </Card>

          <AccountOnlineCard
            key={account}
            account={account}
            online={data.online}
            generatedAt={data.generatedAt}
            lastUpdatedAt={lastUpdatedAt}
            canManage={role === "admin"}
            onRefresh={refresh}
          />

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  DNS 查询
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-1/10 text-chart-1">
                  <Globe2 className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.eventCounts.dns)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  TLS 连接
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-2/10 text-chart-2">
                  <Lock className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.eventCounts.tls)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  HTTP 请求
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-3/10 text-chart-3">
                  <FileText className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.eventCounts.http)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  QUIC 连接
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-4/10 text-chart-4">
                  <Zap className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.eventCounts.quic)}
                </p>
              </CardContent>
            </Card>
          </div>

          {data.totals.events === 0 && data.totals.sessions === 0 ? (
            <EmptyState
              title="未找到该账号的审计数据"
              description="该账号在所选时间范围内没有关联会话或事件。"
              icon={Network}
              className="py-16"
            />
          ) : (
            <>
              <div className="grid gap-4 xl:grid-cols-7">
                <Card className="xl:col-span-4">
                  <CardHeader>
                    <CardTitle className="text-base">事件时间线</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <EventTrendChart data={data.timeline} height={286} />
                  </CardContent>
                </Card>

                <Card className="xl:col-span-3">
                  <CardHeader>
                    <CardTitle className="text-base">Top 域名</CardTitle>
                    <CardDescription>
                      成功 HTTP Host 与 TLS/QUIC SNI（不含 DNS 查询）
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <TopDomainsChart data={data.topDomains} />
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-2">
                  <div className="flex flex-col gap-1.5">
                    <CardTitle className="text-base">IP 历史</CardTitle>
                  </div>
                  <Network className="size-4 text-muted-foreground" />
                </CardHeader>
                <CardContent>
                  {data.ips.length === 0 ? (
                    <EmptyState
                      title="暂无 IP 记录"
                      description="该账号在所选时间范围内没有会话 IP。"
                      icon={Network}
                      className="border-0 p-0 py-10 md:p-0"
                    />
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>客户端 IP</TableHead>
                          <TableHead>首次出现</TableHead>
                          <TableHead>最近活动</TableHead>
                          <TableHead className="text-right">会话数</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {data.ips.map((ip) => (
                          <TableRow key={ip.ip}>
                            <TableCell>
                              <div className="flex items-center gap-1">
                                <span className="font-mono text-xs">
                                  {ip.ip}
                                </span>
                                <CopyButton
                                  value={ip.ip}
                                  label="复制 IP 地址"
                                />
                              </div>
                            </TableCell>
                            <TableCell className="text-xs">
                              {formatDateTime(ip.first)}
                            </TableCell>
                            <TableCell>
                              <div className="text-xs">
                                <p>{formatDateTime(ip.last)}</p>
                                <p className="text-[10px] text-muted-foreground">
                                  {formatRelative(ip.last)}
                                </p>
                              </div>
                            </TableCell>
                            <TableCell className="text-right text-xs tabular-nums">
                              {formatNumber(ip.sessions)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-2">
                  <div className="flex flex-col gap-1.5">
                    <CardTitle className="text-base">关联会话</CardTitle>
                  </div>
                  <Button variant="ghost" size="sm" asChild>
                    <Link
                      href={`/sessions?account=${encodeURIComponent(
                        account,
                      )}&state=history`}
                    >
                      历史会话
                      <ArrowUpRight data-icon="inline-end" />
                    </Link>
                  </Button>
                </CardHeader>
                <CardContent>
                  {data.sessions.length === 0 ? (
                    <EmptyState
                      title="暂无关联会话"
                      description="该账号在所选时间范围内没有认证会话记录。"
                      icon={MonitorSmartphone}
                      className="border-0 p-0 py-10 md:p-0"
                    />
                  ) : (
                    <div className="overflow-hidden rounded-lg border">
                      <SessionTable items={data.sessions} />
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}

          <p className="text-right text-xs text-muted-foreground">
            数据更新于 {formatDateTime(data.generatedAt)} · 时间均为北京时间
          </p>
        </>
      ) : null}
    </div>
  );
}
