"use client";

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  MoreHorizontal,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { RadiusNasDialog } from "@/components/admin/radius-nas-dialog";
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
import type { RadiusNas, RadiusNasResponse } from "@/lib/types";

export function RadiusNasView() {
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<RadiusNas | null>(null);

  const [deleting, setDeleting] = useState<RadiusNas | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [reloadOpen, setReloadOpen] = useState(false);
  const [reloadLoading, setReloadLoading] = useState(false);

  const url = useMemo(
    () =>
      `/api/admin/radius-nas${buildQuery({
        q,
        page,
        pageSize,
      })}`,
    [q, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<RadiusNasResponse>(url, { refreshIntervalMs: 10_000 });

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
      await apiFetch<{ ok: boolean }>(`/api/admin/radius-nas/${deleting.id}`, {
        method: "DELETE",
      });
      toast.success("NAS 客户端已删除", {
        description: "重启 FreeRADIUS 后生效。",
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

  async function handleReload() {
    setReloadLoading(true);
    try {
      await apiFetch<{ ok: boolean }>("/api/admin/apply/freeradius", {
        method: "POST",
      });
      toast.success("FreeRADIUS 已重启");
      setReloadOpen(false);
    } catch (reloadError) {
      toast.error("重启失败", {
        description:
          reloadError instanceof Error
            ? reloadError.message
            : "请稍后重试",
      });
    } finally {
      setReloadLoading(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="NAS 客户端"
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
              新增 NAS
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setReloadOpen(true)}
            >
              <Power data-icon />
              重启 FreeRADIUS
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
          <CardTitle className="text-base">NAS 客户端列表</CardTitle>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field className="w-full sm:max-w-sm">
                <FieldLabel htmlFor="radius-nas-search">搜索 NAS</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="radius-nas-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="地址、名称或描述"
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
                NAS 客户端
              </h2>
              <Badge variant="outline">
                {formatNumber(data?.total ?? 0)} 个
              </Badge>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border bg-card">
            {loading && !data ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>地址</TableHead>
                    <TableHead>短名称</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>端口</TableHead>
                    <TableHead>描述</TableHead>
                    <TableHead>密钥</TableHead>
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
                    <TableHead>地址</TableHead>
                    <TableHead>短名称</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>端口</TableHead>
                    <TableHead>描述</TableHead>
                    <TableHead>密钥</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="p-0">
                        <EmptyState
                          title={q ? "没有匹配的 NAS" : "尚无 NAS 客户端"}
                          description={
                            q
                              ? "请调整搜索关键字后重试。"
                              : "点击右上角“新增 NAS”添加 RADIUS 客户端。"
                          }
                          icon={Server}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="max-w-[220px] truncate font-mono text-xs font-medium">
                          {item.nasname}
                        </TableCell>
                        <TableCell className="text-sm">
                          {item.shortname || "—"}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary">{item.type}</Badge>
                        </TableCell>
                        <TableCell className="font-mono text-xs">
                          {item.ports ?? "—"}
                        </TableCell>
                        <TableCell className="max-w-[220px] truncate text-sm text-muted-foreground">
                          {item.description || "—"}
                        </TableCell>
                        <TableCell>
                          {item.hasSecret ? (
                            <Badge variant="success">已配置</Badge>
                          ) : (
                            <Badge variant="warning">未配置</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`操作 ${item.nasname}`}
                              >
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuGroup>
                                <DropdownMenuItem
                                  onSelect={() => {
                                    setEditing(item);
                                    setDialogOpen(true);
                                  }}
                                >
                                  <Pencil />
                                  编辑
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                  className="text-destructive"
                                  onSelect={() => setDeleting(item)}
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

      <RadiusNasDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        nas={editing}
        onSaved={refresh}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(value) => {
          if (!value) setDeleting(null);
        }}
        title="删除 NAS 客户端"
        description={
          deleting
            ? `删除“${deleting.nasname}”后，该 NAS 将无法通过本机 RADIUS 认证。`
            : ""
        }
        confirmLabel="删除"
        destructive
        loading={deleteLoading}
        onConfirm={handleDelete}
      />

      <ConfirmDialog
        open={reloadOpen}
        onOpenChange={setReloadOpen}
        title="重启 FreeRADIUS"
        description="重启会短暂中断正在进行的 RADIUS 认证，NAS 配置将在重启后生效。"
        confirmLabel="确认重启"
        loading={reloadLoading}
        onConfirm={handleReload}
      />
    </div>
  );
}
