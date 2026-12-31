"use client";

import { useState } from "react";
import { RefreshCw, ScrollText } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import {
  EmptyState,
  ErrorState,
  TableSkeletonRows,
} from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { formatDateTime } from "@/lib/format";

interface AuditLogItem {
  id: number;
  actor: string;
  action: string;
  detail: unknown;
  createdAt: string;
}

interface AuditLogResponse {
  items: AuditLogItem[];
  total: number;
  page: number;
  pageSize: number;
}

const ACTION_LABELS: Record<string, string> = {
  "auth.login": "登录成功",
  "auth.login_failed": "登录失败",
  "auth.logout": "退出登录",
  "auth.password_changed": "修改密码",
  "auth.mfa_challenge": "进入两步验证",
  "auth.mfa_failed": "两步验证失败",
  "auth.mfa_config_error": "两步验证配置异常",
  "auth.mfa_enabled": "启用两步验证",
  "auth.mfa_disabled": "关闭两步验证",
  "admin_user.create": "创建控制台账号",
  "admin_user.update": "修改控制台账号角色",
  "admin_user.enable": "启用控制台账号",
  "admin_user.disable": "禁用控制台账号",
  "admin_user.reset_password": "重置控制台账号密码",
  "admin_user.reset_mfa": "重置控制台账号 MFA",
  "settings.update": "修改设置",
  "radius_user.create": "创建 RADIUS 用户",
  "radius_user.update": "修改 RADIUS 用户",
  "radius_user.delete": "删除 RADIUS 用户",
  "asset.create": "创建资产",
  "asset.update": "修改资产",
  "asset.delete": "删除资产",
  "asset.import": "导入资产",
  "account.force_disconnect": "强制下线账号",
  "ops.apply_zeek": "应用 Zeek 配置",
  "ops.apply_collector": "应用采集器配置",
  "ops.apply_clickhouse_ttl": "应用 ClickHouse TTL",
};

function detailText(detail: unknown): string {
  if (detail === null || detail === undefined) return "";
  if (typeof detail === "string") return detail;
  try {
    return JSON.stringify(detail);
  } catch {
    return String(detail);
  }
}

export function AuditLogView() {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const url = `/api/admin/audit-log?page=${page}&pageSize=${pageSize}`;
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<AuditLogResponse>(url, { refreshIntervalMs: 10_000 });

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="审计日志"
        live={{ lastUpdatedAt, refreshing, intervalMs: 10_000 }}
        actions={
          <Button variant="outline" size="sm" onClick={refresh} disabled={loading}>
            {loading ? <Spinner data-icon /> : <RefreshCw data-icon />}
            刷新
          </Button>
        }
      />

      {error ? <ErrorState message={error} onRetry={refresh} /> : null}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ScrollText data-icon />
            操作记录
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-[180px]">时间</TableHead>
                <TableHead className="w-[160px]">操作者</TableHead>
                <TableHead className="w-[200px]">动作</TableHead>
                <TableHead>详情</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loading && !data ? (
                <TableSkeletonRows columns={4} />
              ) : data?.items.length ? (
                data.items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatDateTime(item.createdAt)}
                    </TableCell>
                    <TableCell className="font-medium">{item.actor}</TableCell>
                    <TableCell>
                      <Badge variant="secondary">
                        {ACTION_LABELS[item.action] ?? item.action}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <code className="block max-w-[640px] truncate text-xs text-muted-foreground">
                        {detailText(item.detail) || "—"}
                      </code>
                    </TableCell>
                  </TableRow>
                ))
              ) : (
                <TableRow>
                  <TableCell colSpan={4}>
                    <EmptyState
                      title="暂无审计日志"
                      description="管理操作和认证事件发生后会显示在这里。"
                      icon={ScrollText}
                    />
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>

          <Pagination
            page={page}
            pageSize={pageSize}
            total={data?.total ?? 0}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            pageSizeOptions={[20, 50, 100]}
            disabled={loading}
          />
        </CardContent>
      </Card>
    </div>
  );
}
