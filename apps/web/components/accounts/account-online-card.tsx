"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { WifiOff } from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { CopyButton } from "@/components/copy-button";
import { EmptyState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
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
import { apiFetch } from "@/lib/client/api";
import { formatDateTime, formatNumber, formatRelative } from "@/lib/format";
import type { AccountDisconnectResponse, AccountOnline } from "@/lib/types";

interface PendingDisconnect {
  scope: "account" | "ip";
  ip?: string;
  sessions: number;
  ips: number;
}

interface AccountOnlineCardProps {
  account: string;
  online: AccountOnline;
  generatedAt: string;
  lastUpdatedAt: Date | null;
  canManage: boolean;
  onRefresh: () => void;
}

function resultDescription(result: AccountDisconnectResponse): string {
  if (result.message) return result.message;

  const parts: string[] = [];
  if (result.disconnectedSessions > 0) {
    parts.push(`已下线 ${result.disconnectedSessions} 个会话`);
  }
  if (result.alreadyOfflineSessions > 0) {
    parts.push(`${result.alreadyOfflineSessions} 个会话此前已离线`);
  }
  if (result.failedSessions > 0) {
    parts.push(`${result.failedSessions} 个会话失败`);
    const failedIps = result.results
      .filter((item) => item.failedSessions > 0)
      .map((item) => item.ip);
    if (failedIps.length > 0) {
      parts.push(`失败 IP：${failedIps.join("、")}`);
    }
    const firstError = result.results.find((item) => item.error)?.error;
    if (firstError) parts.push(firstError);
  }
  return parts.join("；") || "操作已完成";
}

export function AccountOnlineCard({
  account,
  online,
  generatedAt,
  lastUpdatedAt,
  canManage,
  onRefresh,
}: AccountOnlineCardProps) {
  const [pending, setPending] = useState<PendingDisconnect | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const disconnectingRef = useRef(false);
  // Hide rows confirmed down until the collector's next ClickHouse update.
  const [hiddenIps, setHiddenIps] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setHiddenIps((current) => {
      if (current.size === 0) return current;
      const present = new Set(online.ips.map((item) => item.ip));
      const next = new Set(
        Array.from(current).filter((ip) => present.has(ip)),
      );
      return next.size === current.size ? current : next;
    });
  }, [online.ips]);

  const visibleIps = useMemo(
    () => online.ips.filter((item) => !hiddenIps.has(item.ip)),
    [hiddenIps, online.ips],
  );
  const liveSessions =
    hiddenIps.size === 0
      ? online.count
      : visibleIps.reduce((sum, item) => sum + item.sessions, 0);
  const isOnline = liveSessions > 0;
  const lastUpdatedText = formatDateTime(
    lastUpdatedAt?.toISOString() ?? generatedAt,
  );

  async function handleConfirm() {
    if (!pending || disconnectingRef.current) return;
    disconnectingRef.current = true;
    setDisconnecting(true);

    try {
      const body =
        pending.scope === "account"
          ? { scope: "account" as const }
          : { scope: "ip" as const, ip: pending.ip ?? "" };
      const result = await apiFetch<AccountDisconnectResponse>(
        `/api/accounts/${encodeURIComponent(account)}/disconnect`,
        { method: "POST", body: JSON.stringify(body) },
      );

      const confirmed = result.results
        .filter(
          (item) =>
            item.status === "disconnected" ||
            item.status === "already_offline" ||
            item.status === "not_online",
        )
        .map((item) => item.ip);
      if (confirmed.length > 0) {
        setHiddenIps((current) => {
          const next = new Set(current);
          for (const ip of confirmed) next.add(ip);
          return next;
        });
      }

      if (result.ok) {
        toast.success("强制下线成功", {
          description: resultDescription(result),
        });
      } else {
        toast.warning("部分会话下线失败", {
          description: resultDescription(result),
        });
      }
      setPending(null);
      onRefresh();
    } catch (error) {
      toast.error("强制下线失败", {
        description:
          error instanceof Error ? error.message : "请稍后重试",
      });
    } finally {
      disconnectingRef.current = false;
      setDisconnecting(false);
    }
  }

  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-base">实时在线状态</CardTitle>
              <Badge
                variant={isOnline ? "success" : "secondary"}
                className="gap-1.5"
              >
                {isOnline ? (
                  <span
                    className="relative flex size-2"
                    aria-hidden="true"
                  >
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-75" />
                    <span className="relative inline-flex size-2 rounded-full bg-success" />
                  </span>
                ) : null}
                {isOnline ? "在线" : "离线"}
              </Badge>
            </div>
            <CardDescription>
              最近更新 {lastUpdatedText}
            </CardDescription>
          </div>
          {canManage ? (
            <Button
              variant="destructive"
              size="sm"
              onClick={() =>
                setPending({
                  scope: "account",
                  sessions: liveSessions,
                  ips: visibleIps.length,
                })
              }
              disabled={disconnecting || liveSessions === 0}
            >
              {disconnecting && pending?.scope === "account" ? (
                <Spinner data-icon />
              ) : (
                <WifiOff data-icon />
              )}
              全部下线
            </Button>
          ) : null}
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-4 sm:max-w-xs">
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                在线会话
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {formatNumber(liveSessions)}
              </p>
            </div>
            <div>
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                在线 IP
              </p>
              <p className="mt-1 text-xl font-semibold tabular-nums">
                {formatNumber(visibleIps.length)}
              </p>
            </div>
          </div>

          {visibleIps.length === 0 ? (
            <EmptyState
              title="当前无在线会话"
              description="该账号当前没有打开的认证会话。"
              icon={WifiOff}
              className="border-0 p-0 py-10 md:p-0"
            />
          ) : (
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>客户端 IP</TableHead>
                    <TableHead>会话开始</TableHead>
                    <TableHead>最近更新</TableHead>
                    <TableHead className="text-right">会话数</TableHead>
                    {canManage ? (
                      <TableHead className="text-right">操作</TableHead>
                    ) : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleIps.map((item) => (
                    <TableRow key={item.ip}>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <span className="font-mono text-xs">{item.ip}</span>
                          <CopyButton value={item.ip} label="复制 IP 地址" />
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs">
                        {formatDateTime(item.firstSeen)}
                      </TableCell>
                      <TableCell>
                        <div className="text-xs">
                          <p className="whitespace-nowrap">
                            {formatDateTime(item.lastSeen)}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            {formatRelative(item.lastSeen)}
                          </p>
                        </div>
                      </TableCell>
                      <TableCell className="text-right text-xs tabular-nums">
                        {formatNumber(item.sessions)}
                      </TableCell>
                      {canManage ? (
                        <TableCell className="text-right">
                          <Button
                            variant="destructive"
                            size="sm"
                            onClick={() =>
                              setPending({
                                scope: "ip",
                                ip: item.ip,
                                sessions: item.sessions,
                                ips: 1,
                              })
                            }
                            disabled={disconnecting}
                          >
                            {disconnecting &&
                            pending?.scope === "ip" &&
                            pending.ip === item.ip ? (
                              <Spinner data-icon />
                            ) : (
                              <WifiOff data-icon />
                            )}
                            下线
                          </Button>
                        </TableCell>
                      ) : null}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
        title={
          pending?.scope === "account"
            ? "强制下线全部会话"
            : "强制下线该 IP 会话"
        }
        description={
          pending?.scope === "account"
            ? `确认将 ${account} 当前在线的 ${pending.sessions} 个会话（${pending.ips} 个 IP）全部下线？用户需要重新认证后才能上网。`
            : `确认下线 ${pending?.ip ?? ""} 上属于 ${account} 的 ${pending?.sessions ?? 0} 个在线会话？`
        }
        confirmLabel="强制下线"
        destructive
        loading={disconnecting}
        onConfirm={handleConfirm}
      />
    </>
  );
}
