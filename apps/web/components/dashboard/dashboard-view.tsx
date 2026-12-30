"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Globe2,
  MonitorSmartphone,
  Network,
  RefreshCw,
  Users,
} from "lucide-react";

import { EventTrendChart } from "@/components/charts/event-trend-chart";
import { EventTypeDonut } from "@/components/charts/event-type-donut";
import { TopTargetList } from "@/components/dashboard/top-target-list";
import { PageHeader } from "@/components/page-header";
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
import { formatDateTime, formatNumber, formatRelative } from "@/lib/format";
import { RANGE_OPTIONS } from "@/lib/range-options";
import type { OverviewResponse } from "@/lib/types";

export function DashboardView() {
  const [range, setRange] = useState("24h");
  const url = useMemo(
    () => `/api/overview${buildQuery({ range })}`,
    [range],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<OverviewResponse>(url, { refreshIntervalMs: 10_000 });

  const totalEvents = data
    ? Object.values(data.events).reduce((sum, value) => sum + value, 0)
    : 0;
  const maxDomainCount = data?.topDomains[0]?.count ?? 0;
  const maxIpCount = data?.topIps[0]?.count ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="运营概览"
        eyebrow="审计工作台"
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

      {error && !data ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : !data ? (
        <div className="flex flex-col gap-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 4 }).map((_, index) => (
              <Card key={index}>
                <CardHeader>
                  <Skeleton className="h-4 w-24" />
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <Skeleton className="h-8 w-28" />
                  <Skeleton className="h-4 w-full" />
                </CardContent>
              </Card>
            ))}
          </div>
          <div className="grid gap-4 xl:grid-cols-7">
            <Skeleton className="h-[372px] rounded-xl xl:col-span-4" />
            <Skeleton className="h-[372px] rounded-xl xl:col-span-3" />
          </div>
        </div>
      ) : (
        <>
          {error ? <ErrorState message={error} onRetry={refresh} /> : null}

          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  在线用户
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-1/10 text-chart-1">
                  <Users className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.onlineUsers)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  在线设备
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-2/10 text-chart-2">
                  <MonitorSmartphone className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.onlineDevices)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  活跃 IP
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-4/10 text-chart-4">
                  <Network className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(data.activeIps)}
                </p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  事件总量
                </CardTitle>
                <div className="flex size-8 items-center justify-center rounded-lg bg-chart-3/10 text-chart-3">
                  <Activity className="size-4" />
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-1">
                <p className="text-3xl font-semibold tracking-tight tabular-nums">
                  {formatNumber(totalEvents)}
                </p>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 xl:grid-cols-7">
            <Card className="xl:col-span-4">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="flex flex-col gap-1.5">
                  <CardTitle className="text-base">事件趋势</CardTitle>
                </div>
                <Badge variant="outline" className="shrink-0">
                  更新于 {formatDateTime(data.generatedAt)}
                </Badge>
              </CardHeader>
              <CardContent>
                <EventTrendChart data={data.trend} height={296} />
              </CardContent>
            </Card>

            <Card className="xl:col-span-3">
              <CardHeader>
                <CardTitle className="text-base">事件类型分布</CardTitle>
              </CardHeader>
              <CardContent>
                <EventTypeDonut counts={data.events} />
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 xl:grid-cols-7">
            <Card className="xl:col-span-2">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="flex flex-col gap-1.5">
                  <CardTitle className="text-base">Top 域名</CardTitle>
                  <CardDescription>
                    成功 HTTP Host 与 TLS/QUIC SNI（不含 DNS 查询，点击查看事件）
                  </CardDescription>
                </div>
                <Globe2 className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <TopTargetList
                  items={data.topDomains.map((domain) => ({
                    label: domain.domain,
                    count: domain.count,
                  }))}
                  maxCount={maxDomainCount}
                  icon={Globe2}
                  filterParam="domain"
                  range={range}
                  emptyTitle="暂无成功域名"
                  emptyDescription="所选时间范围内没有成功建立连接的 HTTP/TLS/QUIC 域名。"
                />
              </CardContent>
            </Card>

            <Card className="xl:col-span-2">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="flex flex-col gap-1.5">
                  <CardTitle className="text-base">Top IP</CardTitle>
                  <CardDescription>
                    成功 HTTP/TLS/QUIC 连接的目标 IP（点击查看事件）
                  </CardDescription>
                </div>
                <Network className="size-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <TopTargetList
                  items={data.topIps.map((ip) => ({
                    label: ip.ip,
                    count: ip.count,
                  }))}
                  maxCount={maxIpCount}
                  icon={Network}
                  filterParam="serverIp"
                  range={range}
                  emptyTitle="暂无成功 IP"
                  emptyDescription="所选时间范围内没有成功建立连接的 HTTP/TLS/QUIC 目标 IP。"
                  barClassName="bg-chart-2"
                />
              </CardContent>
            </Card>

            <Card className="xl:col-span-3">
              <CardHeader className="flex flex-row items-start justify-between gap-2">
                <div className="flex flex-col gap-1.5">
                  <CardTitle className="text-base">最近在线会话</CardTitle>
                </div>
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/sessions">
                    全部会话
                    <ArrowUpRight data-icon="inline-end" />
                  </Link>
                </Button>
              </CardHeader>
              <CardContent>
                {data.recentSessions.length === 0 ? (
                  <EmptyState
                    title="当前没有在线会话"
                    description="当用户或设备通过认证门户上线后，会话将出现在这里。"
                    icon={MonitorSmartphone}
                    className="border-0 p-0 py-10 md:p-0"
                  />
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>账号</TableHead>
                        <TableHead>客户端 IP</TableHead>
                        <TableHead>状态</TableHead>
                        <TableHead className="text-right">开始时间</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.recentSessions.map((session) => (
                        <TableRow
                          key={`${session.sessionId}-${session.ip}`}
                        >
                          <TableCell>
                            <div className="flex items-center gap-2.5">
                              <Avatar className="size-8">
                                <AvatarFallback className="bg-muted text-xs font-semibold text-muted-foreground">
                                  {session.account
                                    ? session.account
                                        .slice(0, 1)
                                        .toUpperCase()
                                    : "设"}
                                </AvatarFallback>
                              </Avatar>
                              {session.account ? (
                                <Link
                                  href={`/accounts/${encodeURIComponent(
                                    session.account,
                                  )}`}
                                  className="max-w-[180px] truncate text-sm font-medium text-primary hover:underline"
                                >
                                  {session.account}
                                </Link>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <Badge variant="secondary">设备</Badge>
                                  <span className="text-xs text-muted-foreground">
                                    未关联账号
                                  </span>
                                </div>
                              )}
                            </div>
                          </TableCell>
                          <TableCell>
                            <span className="font-mono text-xs">
                              {session.ip}
                            </span>
                          </TableCell>
                          <TableCell>
                            <Badge variant="success" className="gap-1">
                              <span className="size-1.5 rounded-full bg-current" />
                              在线
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <span
                              className="text-xs text-muted-foreground"
                              title={formatDateTime(session.start)}
                            >
                              {formatRelative(session.start)}
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
