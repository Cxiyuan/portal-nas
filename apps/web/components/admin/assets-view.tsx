"use client";

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Download,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";

import { AssetDialog } from "@/components/admin/asset-dialog";
import { AssetImportDialog } from "@/components/admin/asset-import-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import {
  EmptyState,
  ErrorState,
  TableSkeletonRows,
} from "@/components/states";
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
import { ASSET_DEVICE_TYPE_LABELS } from "@/lib/asset-meta";
import { apiFetch, buildQuery, downloadCsv } from "@/lib/client/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import type { Asset, AssetsResponse } from "@/lib/types";

type ExportScope = "all" | "printer";

const REFRESH_INTERVAL_MS = 30_000;

export function AssetsView() {
  const [qDraft, setQDraft] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Asset | null>(null);

  const [importOpen, setImportOpen] = useState(false);
  const [deleting, setDeleting] = useState<Asset | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [exporting, setExporting] = useState<ExportScope | null>(null);

  const url = useMemo(
    () =>
      `/api/admin/assets${buildQuery({
        q,
        page,
        pageSize,
      })}`,
    [q, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<AssetsResponse>(url, {
      refreshIntervalMs: REFRESH_INTERVAL_MS,
    });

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
        `/api/admin/assets/${encodeURIComponent(deleting.mac)}`,
        { method: "DELETE" },
      );
      toast.success("资产已删除", {
        description:
          "未修改 OPNsense；如需停止打印机零交互放行，请在 OPNsense Allowed MAC 中同步移除。",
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

  async function handleExport(scope: ExportScope) {
    if (exporting) return;
    setExporting(scope);
    try {
      const { truncated } = await downloadCsv(
        `/api/admin/assets/export?scope=${scope}`,
        scope === "printer" ? "printer-macs.csv" : "assets.csv",
      );
      if (truncated) {
        toast.warning("导出已截断", {
          description: "仅导出前 10000 条记录，请缩小范围后重试。",
        });
      } else {
        toast.success(
          scope === "printer"
            ? "打印机 MAC 已导出"
            : "资产 CSV 已导出",
        );
      }
    } catch (exportError) {
      toast.error("导出失败", {
        description:
          exportError instanceof Error
            ? exportError.message
            : "请稍后重试",
      });
    } finally {
      setExporting(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="资产设备"
        eyebrow="系统管理"
        description="维护打印机等非用户终端的 MAC 台账；采集器按 MAC 将设备会话关联到资产编号、负责人和部门。"
        live={{
          lastUpdatedAt,
          refreshing,
          intervalMs: REFRESH_INTERVAL_MS,
        }}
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
              新增资产
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setImportOpen(true)}
            >
              <Upload data-icon />
              导入 CSV
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={exporting !== null}
                >
                  <Download data-icon />
                  导出
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuItem
                    onSelect={() => void handleExport("all")}
                  >
                    导出资产 CSV
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => void handleExport("printer")}
                  >
                    导出打印机 MAC CSV
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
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

      <Alert>
        <Printer />
        <AlertTitle>打印机零交互仍需在 OPNsense 手动放行</AlertTitle>
        <AlertDescription>
          标记为“打印机”的 MAC 仍需加入 OPNsense 的{" "}
          <span className="font-medium text-foreground">
            Services → Captive Portal → Administration → Zones → Allowed MAC
            addresses
          </span>
          ，才能零交互认证。本页面只维护资产台账，不会自动同步或修改 OPNsense
          配置；删除台账也不会移除该放行项。
        </AlertDescription>
      </Alert>

      <Card>
        <CardHeader className="flex flex-col gap-4">
          <CardTitle className="text-base">资产列表</CardTitle>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field className="w-full sm:max-w-sm">
                <FieldLabel htmlFor="asset-search">
                  搜索 MAC / 资产编号 / 负责人 / 部门
                </FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="asset-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="例如 PRN、财务或 aa:bb:cc"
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
                资产台账
              </h2>
              <Badge variant="outline">
                {formatNumber(data?.total ?? 0)} 条
              </Badge>
            </div>
          </div>

          <div className="overflow-hidden rounded-lg border bg-card">
            {loading && !data ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>MAC</TableHead>
                    <TableHead>资产编号</TableHead>
                    <TableHead>负责人</TableHead>
                    <TableHead>部门</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>描述</TableHead>
                    <TableHead>更新时间</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={8} />
                </TableBody>
              </Table>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>MAC</TableHead>
                    <TableHead>资产编号</TableHead>
                    <TableHead>负责人</TableHead>
                    <TableHead>部门</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>描述</TableHead>
                    <TableHead>更新时间</TableHead>
                    <TableHead className="w-12 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={8} className="p-0">
                        <EmptyState
                          title={q ? "没有匹配的资产" : "尚无资产记录"}
                          description={
                            q
                              ? "请调整搜索关键字后重试。"
                              : "点击右上角“新增资产”或导入 CSV 建立打印机台账。"
                          }
                          icon={Printer}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((item) => (
                      <TableRow key={item.mac}>
                        <TableCell className="whitespace-nowrap font-mono text-xs font-medium">
                          {item.mac}
                        </TableCell>
                        <TableCell className="max-w-[180px] truncate text-sm">
                          {item.assetId || "—"}
                        </TableCell>
                        <TableCell className="max-w-[140px] truncate text-sm">
                          {item.owner || "—"}
                        </TableCell>
                        <TableCell className="max-w-[140px] truncate text-sm">
                          {item.department || "—"}
                        </TableCell>
                        <TableCell>
                          {item.deviceType === "printer" ? (
                            <Badge variant="info">
                              {ASSET_DEVICE_TYPE_LABELS.printer}
                            </Badge>
                          ) : (
                            <Badge variant="secondary">
                              {ASSET_DEVICE_TYPE_LABELS.other}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[220px] truncate text-sm text-muted-foreground">
                          {item.description || "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
                          {formatDateTime(item.updatedAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`操作 ${item.mac}`}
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

      <AssetDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        asset={editing}
        onSaved={refresh}
      />

      <AssetImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={refresh}
      />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(value) => {
          if (!value) setDeleting(null);
        }}
        title="删除资产"
        description={
          deleting
            ? `删除“${deleting.mac}”的资产台账不会修改 OPNsense。若该设备是打印机且已加入 Allowed MAC，请同时在 OPNsense 中移除，才能停止零交互放行。`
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
