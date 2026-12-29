"use client";

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UsersRound,
} from "lucide-react";
import { toast } from "sonner";

import { RadiusUserDialog } from "@/components/admin/radius-user-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import {
  EmptyState,
  ErrorState,
  TableSkeletonRows,
} from "@/components/states";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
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
import { apiFetch, buildQuery } from "@/lib/client/api";
import { formatNumber, formatSeconds } from "@/lib/format";
import type {
  ConcurrentLimitSource,
  RadiusUser,
  RadiusUsersResponse,
  SettingsResponse,
} from "@/lib/types";

export function RadiusUsersView() {
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RadiusUser | null>(null);

  const [deleting, setDeleting] = useState<RadiusUser | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const url = useMemo(
    () =>
      `/api/admin/radius-users${buildQuery({
        q,
        page,
        pageSize,
      })}`,
    [q, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<RadiusUsersResponse>(url, { refreshIntervalMs: 10_000 });
  const settings = useApi<SettingsResponse>("/api/admin/settings", {
    refreshIntervalMs: 60_000,
  });

  const defaults = useMemo(() => {
    const map = new Map<string, string | null>(
      (settings.data?.items ?? []).map(
        (item) => [item.key, item.value] as const,
      ),
    );
    const read = (key: string) => {
      const value = Number(map.get(key) ?? "");
      return Number.isFinite(value) && value > 0 ? value : null;
    };
    return {
      sessionTimeout: read("radius.defaultSessionTimeout"),
      idleTimeout: read("radius.defaultIdleTimeout"),
      interimInterval: read("radius.interimInterval"),
    };
  }, [settings.data]);

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQ(qDraft.trim());
    setPage(1);
  }

  function handleReset() {
    setQDraft("");
    setQ("");
    setPage(1);
  }

  async function handleDelete() {
    if (!deleting) return;
    setDeleteLoading(true);
    try {
      await apiFetch<{ ok: boolean }>(
        `/api/admin/radius-users/${encodeURIComponent(deleting.username)}`,
        { method: "DELETE" },
      );
      toast.success("RADIUS 用户已删除", {
        description: `${deleting.username} 的 radcheck / radreply 记录已移除。`,
      });
      const wasLastItem = (data?.items.length ?? 0) === 1 && page > 1;
      setDeleting(null);
      if (wasLastItem) {
        setPage(page - 1);
      } else {
        refresh();
      }
    } catch (deleteError) {
      toast.error("删除失败", {
        description:
          deleteError instanceof Error
            ? deleteError.message
            : "请稍后重试",
      });
    } finally {
      setDeleteLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="用户管理"
        eyebrow="认证管理"
        live={{ lastUpdatedAt, refreshing, intervalMs: 10_000 }}
        actions={
          <>
            <Button
              size="sm"
              onClick={() => {
                setEditing(null);
                setDialogOpen(true);
              }}
            >
              <Plus data-icon />
              新增用户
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

      <Card>
        <CardHeader className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="text-base">用户列表</CardTitle>
          </div>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field className="w-full sm:max-w-sm">
                <FieldLabel htmlFor="radius-search">搜索用户名</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="radius-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="例如 zhangsan 或 张三"
                  />
                </InputGroup>
              </Field>
              <div className="flex items-center gap-2">
                <Button type="submit" size="sm">
                  <Search data-icon />
                  查询
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleReset}
                >
                  <RotateCcw data-icon />
                  重置
                </Button>
              </div>
            </FieldGroup>
          </form>
        </CardHeader>

        <CardContent className="flex flex-col gap-4">
          {error ? <ErrorState message={error} onRetry={refresh} /> : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                用户列表
              </h2>
              <Badge variant="outline">
                {formatNumber(data?.total ?? 0)} 个账号
              </Badge>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border bg-card">
            {loading && !data ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用户名</TableHead>
                    <TableHead>密码状态</TableHead>
                    <TableHead>并发上限</TableHead>
                    <TableHead>会话超时</TableHead>
                    <TableHead>空闲超时</TableHead>
                    <TableHead>计费间隔</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={7} />
                </TableBody>
              </Table>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>用户名</TableHead>
                    <TableHead>密码状态</TableHead>
                    <TableHead>并发上限</TableHead>
                    <TableHead>会话超时</TableHead>
                    <TableHead>空闲超时</TableHead>
                    <TableHead>计费间隔</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="p-0">
                        <EmptyState
                          title={
                            q ? "没有匹配的用户" : "尚无 RADIUS 用户"
                          }
                          description={
                            q
                              ? "请调整搜索关键字后重试。"
                              : "点击右上角“新增用户”创建首个 RADIUS 认证账号。"
                          }
                          icon={UsersRound}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((user) => (
                      <TableRow key={user.username}>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <Avatar className="size-8">
                              <AvatarFallback className="bg-muted text-xs font-semibold text-muted-foreground">
                                {user.username.slice(0, 1).toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <span className="max-w-[220px] truncate font-mono text-xs font-medium">
                              {user.username}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          {user.hasPassword ? (
                            <Badge variant="success">已设置</Badge>
                          ) : (
                            <Badge variant="warning">未设置</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="font-mono">
                              {user.effectiveConcurrentLimit}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {concurrentLimitSourceLabel(
                                user.concurrentLimitSource,
                              )}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span
                            className="text-xs"
                            title={
                              user.sessionTimeout
                                ? `${user.sessionTimeout} 秒`
                                : "未设置"
                            }
                          >
                            {formatSeconds(user.sessionTimeout)}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span
                            className="text-xs"
                            title={
                              user.idleTimeout
                                ? `${user.idleTimeout} 秒`
                                : "未设置"
                            }
                          >
                            {formatSeconds(user.idleTimeout)}
                          </span>
                        </TableCell>
                        <TableCell>
                          <span
                            className="text-xs"
                            title={
                              user.interimInterval
                                ? `${user.interimInterval} 秒`
                                : "未设置"
                            }
                          >
                            {formatSeconds(user.interimInterval)}
                          </span>
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                className="size-8"
                                aria-label={`操作 ${user.username}`}
                              >
                                <MoreHorizontal data-icon />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-40">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    setEditing(user);
                                    setDialogOpen(true);
                                  }}
                                >
                                  <Pencil data-icon />
                                  编辑
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  onSelect={() => setDeleting(user)}
                                  className="text-destructive focus:text-destructive"
                                >
                                  <Trash2 data-icon />
                                  删除
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            )}
          </div>

          {data ? (
            <Pagination
              page={data.page}
              pageSize={data.pageSize}
              total={data.total}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size);
                setPage(1);
              }}
              pageSizeOptions={[20, 50, 100]}
              disabled={loading}
            />
          ) : null}
        </CardContent>
      </Card>

      <RadiusUserDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        user={editing}
        defaults={defaults}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title="删除 RADIUS 用户"
        description={
          deleting
            ? `确认删除 ${deleting.username}？将移除其 radcheck 与 radreply 记录；不会强制断开已在线会话。`
            : ""
        }
        confirmLabel="删除用户"
        destructive
        loading={deleteLoading}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function concurrentLimitSourceLabel(source: ConcurrentLimitSource): string {
  switch (source) {
    case "user":
      return "个人";
    case "group":
      return "用户组";
    default:
      return "默认";
  }
}
