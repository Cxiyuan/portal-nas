"use client";

import { useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Activity,
  AlertTriangle,
  Database,
  MonitorSmartphone,
  RefreshCw,
  Server,
  ShieldCheck,
  Wrench,
} from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useApi } from "@/hooks/use-api";
import {
  formatDateTime,
  formatNumber,
  formatRelative,
} from "@/lib/format";
import type { HealthResponse, RadiusHealth } from "@/lib/types";

type ServiceKey =
  | "clickhouse"
  | "mariadb"
  | "zeek"
  | "collector"
  | "opsAgent"
  | "radius";

type ServiceFilter = "all" | "failing";

const SERVICES: Array<{
  key: ServiceKey;
  title: string;
  icon: LucideIcon;
}> = [
  {
    key: "clickhouse",
    title: "ClickHouse",
    icon: Database,
  },
  {
    key: "mariadb",
    title: "MariaDB",
    icon: Server,
  },
  {
    key: "zeek",
    title: "Zeek 采集引擎",
    icon: Activity,
  },
  {
    key: "collector",
    title: "会话采集器",
    icon: MonitorSmartphone,
  },
  {
    key: "radius",
    title: "FreeRADIUS",
    icon: ShieldCheck,
  },
  {
    key: "opsAgent",
    title: "运维代理",
    icon: Wrench,
  },
];

const DEPENDENCY_LABELS: Record<string, string> = {
  mariadb: "MariaDB",
  clickhouse: "ClickHouse",
  docker: "Docker",
};

function StatusBadge({ ok }: { ok: boolean }) {
  return (
    <Badge variant={ok ? "success" : "destructive"} className="gap-1">
      <span className="size-1.5 rounded-full bg-current" />
      {ok ? "正常" : "异常"}
    </Badge>
  );
}

function ServiceDetails({
  serviceKey,
  check,
}: {
  serviceKey: ServiceKey;
  check: RadiusHealth;
}) {
  return (
    <div className="flex flex-col gap-3 text-sm">
      {check.latencyMs !== undefined ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">响应耗时</span>
          <span className="font-medium tabular-nums">{check.latencyMs} ms</span>
        </div>
      ) : null}

      {serviceKey === "zeek" ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">最近事件</span>
          <span
            className="text-right text-xs"
            title={formatDateTime(check.lastEventAt)}
          >
            {check.lastEventAt
              ? formatRelative(check.lastEventAt)
              : "暂无数据"}
          </span>
        </div>
      ) : null}

      {serviceKey === "collector" ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">最近更新</span>
            <span
              className="text-right text-xs"
              title={formatDateTime(check.lastPollAt)}
            >
              {check.lastPollAt ? formatRelative(check.lastPollAt) : "暂无数据"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">在线会话</span>
            <span className="font-medium tabular-nums">
              {formatNumber(check.openSessions ?? 0)}
            </span>
          </div>
          {check.suspectClientIps !== undefined ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">可疑 IP 会话</span>
              <Badge
                variant={check.suspectClientIps > 0 ? "destructive" : "outline"}
              >
                {formatNumber(check.suspectClientIps)}
              </Badge>
            </div>
          ) : null}
          {check.multiClientIpSessions !== undefined ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">多地址会话</span>
              <Badge variant="outline">
                {formatNumber(check.multiClientIpSessions)}
              </Badge>
            </div>
          ) : null}
          {check.accountingOk !== undefined && check.accountingOk !== null ? (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">计费写入</span>
                <Badge
                  variant={check.accountingOk ? "success" : "destructive"}
                  className="gap-1"
                >
                  <span className="size-1.5 rounded-full bg-current" />
                  {check.accountingOk ? "正常" : "异常"}
                </Badge>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">最近计费写入</span>
                <span
                  className="text-right text-xs"
                  title={formatDateTime(check.accountingLastWriteAt)}
                >
                  {check.accountingLastWriteAt
                    ? formatRelative(check.accountingLastWriteAt)
                    : "暂无数据"}
                </span>
              </div>
            </>
          ) : null}
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">数据来源</span>
            <Badge variant="outline">
              {check.source === "health_file" ? "健康文件" : "依据数据库推断"}
            </Badge>
          </div>
        </>
      ) : null}

      {serviceKey === "radius" ? (
        <>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">探测结果</span>
            <span className="font-mono text-xs">
              {check.probeReply ?? "未知"}
            </span>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">
              无效 Message-Authenticator
            </span>
            <Badge
              variant={
                (check.invalidAuthenticatorCount ?? 0) > 0
                  ? "destructive"
                  : "outline"
              }
              className="gap-1 tabular-nums"
            >
              {formatNumber(check.invalidAuthenticatorCount ?? 0)}
            </Badge>
          </div>
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">最近一次</span>
            <span
              className="text-right text-xs"
              title={formatDateTime(check.lastInvalidAuthenticatorAt)}
            >
              {check.lastInvalidAuthenticatorAt
                ? formatRelative(check.lastInvalidAuthenticatorAt)
                : "无"}
            </span>
          </div>
          {check.logAvailable === false ? (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-foreground">RADIUS 日志</span>
              <Badge variant="outline">不可用</Badge>
            </div>
          ) : null}
        </>
      ) : null}

      {serviceKey === "opsAgent" && check.version ? (
        <div className="flex items-center justify-between gap-3">
          <span className="text-muted-foreground">版本</span>
          <span className="font-mono text-xs">{check.version}</span>
        </div>
      ) : null}

      {serviceKey === "opsAgent" && check.dependencies ? (
        <div className="flex flex-col gap-2">
          <span className="text-xs text-muted-foreground">依赖检查</span>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(check.dependencies).map(([name, ok]) => (
              <Badge
                key={name}
                variant={ok ? "success" : "destructive"}
                className="gap-1"
              >
                <span className="size-1.5 rounded-full bg-current" />
                {DEPENDENCY_LABELS[name] ?? name}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      {check.detail ? (
        <p className="text-xs leading-5 text-muted-foreground">
          {check.detail}
        </p>
      ) : null}

      {check.error ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription className="break-words text-xs">
            {check.error}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export function HealthView() {
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<HealthResponse>("/api/admin/health", {
      refreshIntervalMs: 10_000,
    });
  const [filter, setFilter] = useState<ServiceFilter>("all");

  const checks = data
    ? SERVICES.map((service) => ({
        ...service,
        check: data[service.key],
      }))
    : [];
  const failing = checks.filter((item) => !item.check.ok);
  const allOk = data ? failing.length === 0 : false;
  const visibleChecks =
    filter === "failing" ? checks.filter((item) => !item.check.ok) : checks;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="系统健康"
        eyebrow="系统管理"
        live={{ lastUpdatedAt, refreshing, intervalMs: 10_000 }}
        actions={
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                onClick={refresh}
                disabled={loading}
              >
                {loading ? <Spinner data-icon /> : <RefreshCw data-icon />}
                立即检查
              </Button>
            </TooltipTrigger>
            <TooltipContent>立即重新检查全部组件</TooltipContent>
          </Tooltip>
        }
      />

      {error && !data ? <ErrorState message={error} onRetry={refresh} /> : null}

      {!data && !error ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <Skeleton key={index} className="h-[210px] rounded-xl" />
          ))}
        </div>
      ) : null}

      {data ? (
        <>
          <Alert variant={allOk ? "default" : "destructive"}>
            {allOk ? <ShieldCheck /> : <AlertTriangle />}
            <AlertTitle>
              {allOk
                ? "全部组件运行正常"
                : `${failing.length} 个组件需要关注`}
            </AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                最近检查于 {formatDateTime(data.checkedAt)} · 北京时间
              </span>
              <Badge variant={allOk ? "success" : "warning"}>
                {allOk ? "系统健康" : "存在异常"}
              </Badge>
            </AlertDescription>
          </Alert>

          {error ? <ErrorState message={error} onRetry={refresh} /> : null}

          <Tabs
            value={filter}
            onValueChange={(value) =>
              setFilter(value === "failing" ? "failing" : "all")
            }
          >
            <TabsList>
              <TabsTrigger value="all">全部服务</TabsTrigger>
              <TabsTrigger value="failing">
                异常服务{failing.length > 0 ? ` (${failing.length})` : ""}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {visibleChecks.length === 0 ? (
            <Empty className="border">
              <EmptyHeader>
                <EmptyTitle>全部服务运行正常</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {visibleChecks.map(
                ({ key, title, icon: Icon, check }) => (
                  <Card key={key}>
                    <CardHeader className="flex flex-row items-start justify-between gap-2">
                      <div className="flex items-start gap-3">
                        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                          <Icon className="size-5" />
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <CardTitle className="text-base">{title}</CardTitle>
                        </div>
                      </div>
                      <StatusBadge ok={check.ok} />
                    </CardHeader>
                    <CardContent>
                      <ServiceDetails serviceKey={key} check={check} />
                    </CardContent>
                  </Card>
                ),
              )}
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
