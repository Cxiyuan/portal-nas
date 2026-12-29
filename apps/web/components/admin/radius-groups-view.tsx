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
  Users,
} from "lucide-react";
import { toast } from "sonner";

import { RadiusGroupDialog } from "@/components/admin/radius-group-dialog";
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
import { formatNumber } from "@/lib/format";
import { DEFAULT_CONCURRENT_LIMIT } from "@/lib/radius-limits";
import type { RadiusGroup, RadiusGroupsResponse } from "@/lib/types";

export function RadiusGroupsView() {
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RadiusGroup | null>(null);

  const [deleting, setDeleting] = useState<RadiusGroup | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);

  const url = useMemo(
    () =>
      `/api/admin/radius-groups${buildQuery({
        q,
        page,
        pageSize,
      })}`,
    [q, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<RadiusGroupsResponse>(url, { refreshIntervalMs: 10_000 });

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
        `/api/admin/radius-groups/${encodeURIComponent(deleting.groupname)}`,
        { method: "DELETE" },
      );
      toast.success("用户组已删除");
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
        title="用户组"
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
              新增用户组
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={refresh}
              disabled={loading}
            >
              <RefreshCw data-icon />
              刷新
            </Button>
          </>
        }
      />

      <Card>
        <CardHeader className="flex flex-col gap-4">
          <CardTitle className="text-base">用户组列表</CardTitle>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field className="w-full sm:max-w-sm">
                <FieldLabel htmlFor="radius-group-search">搜索组名</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="radius-group-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="支持部分匹配"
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
                用户组
              </h2>
              <Badge variant="outline">
                {formatNumber(data?.total ?? 0)} 个组
              </Badge>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border bg-card">
            {loading && !data ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>组名</TableHead>
                    <TableHead>并发上限</TableHead>
                    <TableHead>成员</TableHead>
                    <TableHead>检查属性</TableHead>
                    <TableHead>回复属性</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={6} />
                </TableBody>
              </Table>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>组名</TableHead>
                    <TableHead>并发上限</TableHead>
                    <TableHead>成员</TableHead>
                    <TableHead>检查属性</TableHead>
                    <TableHead>回复属性</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="p-0">
                        <EmptyState
                          title={q ? "没有匹配的用户组" : "尚无用户组"}
                          description={
                            q
                              ? "请调整搜索关键字后重试。"
                              : "点击右上角“新增用户组”创建首个用户组。"
                          }
                          icon={Users}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((group) => (
                      <TableRow key={group.groupname}>
                        <TableCell>
                          <div className="flex items-center gap-2.5">
                            <Avatar className="size-8">
                              <AvatarFallback className="bg-muted text-xs font-semibold text-muted-foreground">
                                {group.groupname.slice(0, 1).toUpperCase()}
                              </AvatarFallback>
                            </Avatar>
                            <span className="max-w-[220px] truncate font-mono text-xs font-medium">
                              {group.groupname}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="outline" className="font-mono">
                              {group.concurrentLimit ?? DEFAULT_CONCURRENT_LIMIT}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {group.concurrentLimit !== null
                                ? "组设置"
                                : "默认"}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <MemberBadges members={group.members} />
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {formatNumber(group.checkAttributes.length)}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline">
                            {formatNumber(group.replyAttributes.length)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`操作 ${group.groupname}`}
                              >
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    setEditing(group);
                                    setDialogOpen(true);
                                  }}
                                >
                                  <Pencil />
                                  编辑
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  className="text-destructive"
                                  onSelect={() => setDeleting(group)}
                                >
                                  <Trash2 />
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

          <Pagination
            page={page}
            pageSize={pageSize}
            total={data?.total ?? 0}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size);
              setPage(1);
            }}
            disabled={loading}
          />
        </CardContent>
      </Card>

      <RadiusGroupDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        group={editing}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(value) => {
          if (!value) setDeleting(null);
        }}
        title="删除用户组"
        description={
          deleting
            ? `删除“${deleting.groupname}”将移除其组属性与成员关系，不会删除用户账号。`
            : ""
        }
        confirmLabel="删除"
        destructive
        loading={deleteLoading}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function MemberBadges({ members }: { members: string[] }) {
  if (members.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }
  const visible = members.slice(0, 3);
  const rest = members.length - visible.length;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {visible.map((member) => (
        <Badge key={member} variant="secondary" className="font-mono">
          {member}
        </Badge>
      ))}
      {rest > 0 ? <Badge variant="outline">+{rest}</Badge> : null}
    </div>
  );
}
