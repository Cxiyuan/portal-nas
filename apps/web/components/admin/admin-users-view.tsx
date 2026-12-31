"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  UserCheck,
  UserCog,
  UserX,
} from "lucide-react";
import { toast } from "sonner";

import { AdminUserDialog } from "@/components/admin/admin-user-dialog";
import { AdminUserPasswordDialog } from "@/components/admin/admin-user-password-dialog";
import { AdminUserRoleDialog } from "@/components/admin/admin-user-role-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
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
import { formatDateTime, formatNumber, roleLabel } from "@/lib/format";
import type { AdminUserItem, AdminUsersResponse } from "@/lib/types";

interface EnabledChange {
  user: AdminUserItem;
  enabled: boolean;
}

export function AdminUsersView() {
  const router = useRouter();
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [createOpen, setCreateOpen] = useState(false);
  const [roleUser, setRoleUser] = useState<AdminUserItem | null>(null);
  const [passwordUser, setPasswordUser] = useState<AdminUserItem | null>(null);
  const [mfaUser, setMfaUser] = useState<AdminUserItem | null>(null);
  const [mfaLoading, setMfaLoading] = useState(false);
  const [enabledChange, setEnabledChange] = useState<EnabledChange | null>(
    null,
  );
  const [enabledLoading, setEnabledLoading] = useState(false);

  const url = useMemo(
    () =>
      `/api/admin/users${buildQuery({
        q,
        page,
        pageSize,
      })}`,
    [q, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<AdminUsersResponse>(url, { refreshIntervalMs: 30_000 });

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

  async function handleSessionInvalidated(message: string) {
    toast.info(message, {
      description: "当前会话已失效，请重新登录。",
    });
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // The server-side session check rejects this account regardless.
    }
    router.replace("/login");
    router.refresh();
  }

  async function handleResetMfa() {
    if (!mfaUser || mfaLoading) return;
    setMfaLoading(true);
    try {
      await apiFetch<{ ok: boolean }>(
        `/api/admin/users/${encodeURIComponent(mfaUser.username)}/reset-mfa`,
        { method: "POST" },
      );
      toast.success("两步验证已重置", {
        description: `${mfaUser.username} 下次登录只需密码，建议尽快重新绑定。`,
      });
      setMfaUser(null);
      refresh();
    } catch (requestError) {
      toast.error("重置失败", {
        description:
          requestError instanceof Error ? requestError.message : "请稍后重试",
      });
    } finally {
      setMfaLoading(false);
    }
  }

  async function handleToggleEnabled() {
    if (!enabledChange || enabledLoading) return;
    const { user, enabled } = enabledChange;
    setEnabledLoading(true);
    try {
      const result = await apiFetch<{
        ok: boolean;
        sessionInvalidated: boolean;
      }>(`/api/admin/users/${encodeURIComponent(user.username)}/enabled`, {
        method: "POST",
        body: JSON.stringify({ enabled }),
      });
      toast.success(enabled ? "账号已启用" : "账号已禁用", {
        description: enabled
          ? `${user.username} 可以重新登录控制台。`
          : `${user.username} 的后续控制台请求会立即被拒绝。`,
      });
      setEnabledChange(null);
      if (result.sessionInvalidated) {
        await handleSessionInvalidated("当前账号已被禁用");
      } else {
        refresh();
      }
    } catch (requestError) {
      toast.error(enabled ? "启用失败" : "禁用失败", {
        description:
          requestError instanceof Error ? requestError.message : "请稍后重试",
      });
    } finally {
      setEnabledLoading(false);
    }
  }

  const enabledDescription = enabledChange
    ? enabledChange.enabled
      ? `确认启用 ${enabledChange.user.username}？该账号将可以重新登录控制台。`
      : enabledChange.user.self
        ? "禁用当前账号后，本会话会在下一次请求时失效并退出登录。确认继续？"
        : `确认禁用 ${enabledChange.user.username}？该账号的所有控制台请求会立即被拒绝；最后一个启用的管理员不能被禁用。`
    : "";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="管理员账号"
        eyebrow="系统管理"
        description="控制台登录账号（audit_ui.users），与认证管理中的 RADIUS 用户无关。"
        live={{ lastUpdatedAt, refreshing, intervalMs: 30_000 }}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link href="/account/security">
                <ShieldCheck data-icon />
                我的安全设置
              </Link>
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus data-icon />
              新增账号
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
            <CardTitle className="text-base">账号列表</CardTitle>
          </div>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field className="w-full sm:max-w-sm">
                <FieldLabel htmlFor="admin-user-search">搜索用户名</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="admin-user-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="用户名关键字"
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
                账号列表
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
                    <TableHead>角色</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>MFA</TableHead>
                    <TableHead>创建时间</TableHead>
                    <TableHead>更新时间</TableHead>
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
                    <TableHead>角色</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>MFA</TableHead>
                    <TableHead>创建时间</TableHead>
                    <TableHead>更新时间</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="p-0">
                        <EmptyState
                          title={q ? "没有匹配的账号" : "尚无控制台账号"}
                          description={
                            q
                              ? "请调整搜索关键字后重试。"
                              : "点击右上角“新增账号”创建管理员或审计员。"
                          }
                          icon={UserCog}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((user) => (
                      <TableRow key={user.username}>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="max-w-[220px] truncate font-mono text-xs font-medium">
                              {user.username}
                            </span>
                            {user.self ? (
                              <Badge variant="outline">当前账号</Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={
                              user.role === "admin" ? "info" : "secondary"
                            }
                          >
                            {roleLabel(user.role)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {user.enabled ? (
                            <Badge variant="success">启用</Badge>
                          ) : (
                            <Badge variant="secondary">已禁用</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          {user.mfaEnabled ? (
                            <Badge variant="success">已启用</Badge>
                          ) : user.mfaPending ? (
                            <Badge variant="warning">绑定中</Badge>
                          ) : (
                            <Badge variant="outline">未启用</Badge>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(user.createdAt)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(user.updatedAt)}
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
                            <DropdownMenuContent align="end" className="w-44">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onSelect={() => setRoleUser(user)}
                                >
                                  <Pencil data-icon />
                                  修改角色
                                </DropdownMenuItem>
                                {!user.self ? (
                                  <DropdownMenuItem
                                    onSelect={() => setPasswordUser(user)}
                                  >
                                    <KeyRound data-icon />
                                    重置密码
                                  </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuItem
                                  disabled={
                                    user.self ||
                                    (!user.mfaEnabled && !user.mfaPending)
                                  }
                                  onSelect={() => setMfaUser(user)}
                                >
                                  <ShieldOff data-icon />
                                  重置 MFA
                                </DropdownMenuItem>
                              </DropdownMenuGroup>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() =>
                                  setEnabledChange({
                                    user,
                                    enabled: !user.enabled,
                                  })
                                }
                                className={
                                  user.enabled
                                    ? "text-destructive focus:text-destructive"
                                    : ""
                                }
                              >
                                {user.enabled ? (
                                  <UserX data-icon />
                                ) : (
                                  <UserCheck data-icon />
                                )}
                                {user.enabled ? "禁用账号" : "启用账号"}
                              </DropdownMenuItem>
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

      <AdminUserDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSaved={refresh}
      />

      <AdminUserRoleDialog
        open={Boolean(roleUser)}
        onOpenChange={(open) => {
          if (!open) setRoleUser(null);
        }}
        user={roleUser}
        onSaved={(sessionInvalidated) => {
          if (sessionInvalidated) {
            void handleSessionInvalidated("当前账号角色已变更");
          } else {
            refresh();
          }
        }}
      />

      <AdminUserPasswordDialog
        open={Boolean(passwordUser)}
        onOpenChange={(open) => {
          if (!open) setPasswordUser(null);
        }}
        user={passwordUser}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={Boolean(mfaUser)}
        onOpenChange={(open) => {
          if (!open) setMfaUser(null);
        }}
        title="重置两步验证"
        description={
          mfaUser
            ? `确认重置 ${mfaUser.username} 的两步验证？将清除密钥、恢复码和防重放状态；该账号下次登录只需密码，现有会话不会立即失效。`
            : ""
        }
        confirmLabel="重置 MFA"
        destructive
        loading={mfaLoading}
        onConfirm={handleResetMfa}
      />

      <ConfirmDialog
        open={Boolean(enabledChange)}
        onOpenChange={(open) => {
          if (!open) setEnabledChange(null);
        }}
        title={enabledChange?.enabled ? "启用账号" : "禁用账号"}
        description={enabledDescription}
        confirmLabel={enabledChange?.enabled ? "启用账号" : "禁用账号"}
        destructive={!enabledChange?.enabled}
        loading={enabledLoading}
        onConfirm={handleToggleEnabled}
      />
    </div>
  );
}
