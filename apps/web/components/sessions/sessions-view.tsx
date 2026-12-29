"use client";

import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Download,
  MonitorSmartphone,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { SessionTable } from "@/components/sessions/session-table";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import {
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useApi } from "@/hooks/use-api";
import { buildQuery, downloadCsv, beijingInputToIso } from "@/lib/client/api";
import { formatNumber } from "@/lib/format";
import { SESSION_RANGE_OPTIONS } from "@/lib/range-options";
import type { SessionsResponse } from "@/lib/types";

type SessionState = "online" | "history";

interface FilterState {
  state: SessionState;
  account: string;
  ip: string;
  range: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: Omit<FilterState, "state"> = {
  account: "",
  ip: "",
  range: "all",
  from: "",
  to: "",
};

export function SessionsView() {
  const searchParams = useSearchParams();

  const initial = useMemo<FilterState>(() => {
    const state: SessionState =
      searchParams.get("state") === "history" ? "history" : "online";
    return {
      state,
      account: searchParams.get("account") ?? "",
      ip: searchParams.get("ip") ?? "",
      range: "all",
      from: "",
      to: "",
    };
  }, [searchParams]);

  const [draft, setDraft] = useState<FilterState>(initial);
  const [applied, setApplied] = useState<FilterState>(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [exporting, setExporting] = useState(false);

  const timeParams = useMemo(() => {
    const from = beijingInputToIso(applied.from);
    const to = beijingInputToIso(applied.to);
    if (from && to) return { from, to };
    if (!from && !to && applied.range !== "all") {
      return { range: applied.range };
    }
    return {};
  }, [applied.from, applied.to, applied.range]);

  const url = useMemo(
    () =>
      `/api/sessions${buildQuery({
        state: applied.state,
        account: applied.account,
        ip: applied.ip,
        page,
        pageSize,
        ...timeParams,
      })}`,
    [applied.account, applied.ip, applied.state, page, pageSize, timeParams],
  );

  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<SessionsResponse>(url, { refreshIntervalMs: 5_000 });

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (Boolean(draft.from) !== Boolean(draft.to)) {
      toast.warning("请完整填写时间范围", {
        description: "自定义开始时间与结束时间需要同时填写。",
      });
      return;
    }
    setApplied({
      ...draft,
      account: draft.account.trim(),
      ip: draft.ip.trim(),
    });
    setPage(1);
  }

  function handleReset() {
    const next: FilterState = { state: draft.state, ...EMPTY_FILTERS };
    setDraft(next);
    setApplied(next);
    setPage(1);
  }

  function handleStateChange(value: string) {
    const state: SessionState = value === "history" ? "history" : "online";
    setDraft((current) => ({ ...current, state }));
    setApplied((current) => ({ ...current, state }));
    setPage(1);
  }

  async function handleExport() {
    if (Boolean(applied.from) !== Boolean(applied.to)) {
      toast.warning("请完整填写时间范围", {
        description: "自定义开始时间与结束时间需要同时填写。",
      });
      return;
    }
    setExporting(true);
    try {
      const result = await downloadCsv(
        `/api/export/sessions${buildQuery({
          state: applied.state,
          account: applied.account,
          ip: applied.ip,
          ...timeParams,
        })}`,
        "sessions.csv",
      );
      if (result.truncated) {
        toast.warning("导出已截断", {
          description: "结果超过 20,000 条，文件只包含前 20,000 条。",
        });
      } else {
        toast.success("导出已开始", {
          description: "CSV 文件将自动下载，单次最多 20,000 条。",
        });
      }
    } catch (exportError) {
      toast.error("导出失败", {
        description:
          exportError instanceof Error ? exportError.message : "请稍后重试",
      });
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="会话管理"
        eyebrow="审计工作台"
        live={{ lastUpdatedAt, refreshing, intervalMs: 5_000 }}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExport()}
              disabled={exporting}
            >
              {exporting ? <Spinner data-icon /> : <Download data-icon />}
              导出 CSV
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
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-col gap-1.5">
              <CardTitle className="text-base">会话检索</CardTitle>
            </div>
            <Tabs value={draft.state} onValueChange={handleStateChange}>
              <TabsList>
                <TabsTrigger value="online">在线会话</TabsTrigger>
                <TabsTrigger value="history">历史会话</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <form onSubmit={handleSearch}>
            <FieldGroup className="grid gap-3 lg:grid-cols-12">
              <Field className="lg:col-span-3">
                <FieldLabel htmlFor="session-account">账号</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="session-account"
                    placeholder="支持部分匹配，例如 zhangsan"
                    value={draft.account}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        account: event.target.value,
                      }))
                    }
                  />
                </InputGroup>
              </Field>
              <Field className="lg:col-span-3">
                <FieldLabel htmlFor="session-ip">客户端 IP</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="session-ip"
                    placeholder="支持部分匹配，例如 10.44.77."
                    value={draft.ip}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        ip: event.target.value,
                      }))
                    }
                  />
                </InputGroup>
              </Field>
              <Field className="lg:col-span-2">
                <FieldLabel>快捷时间</FieldLabel>
                <Select
                  value={draft.range}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      range: value,
                      from: "",
                      to: "",
                    }))
                  }
                >
                  <SelectTrigger aria-label="快捷时间范围">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {SESSION_RANGE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field className="lg:col-span-4">
                <FieldLabel>自定义时间（北京时间）</FieldLabel>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    type="datetime-local"
                    aria-label="开始时间"
                    value={draft.from}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        from: event.target.value,
                      }))
                    }
                  />
                  <Input
                    type="datetime-local"
                    aria-label="结束时间"
                    value={draft.to}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        to: event.target.value,
                      }))
                    }
                  />
                </div>
              </Field>
              <div className="flex flex-wrap items-center gap-2 lg:col-span-12">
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
                {applied.state === "online" ? "在线会话" : "历史会话"}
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
                    <TableHead>账号 / 会话</TableHead>
                    <TableHead>客户端</TableHead>
                    <TableHead className="hidden md:table-cell">
                      开始时间
                    </TableHead>
                    <TableHead>结束时间</TableHead>
                    <TableHead className="hidden lg:table-cell">时长</TableHead>
                    <TableHead className="hidden xl:table-cell">流量</TableHead>
                    <TableHead>认证方式</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={7} />
                </TableBody>
              </Table>
            ) : (
              <SessionTable
                items={data?.items ?? []}
                emptyState={
                  <EmptyState
                    title={
                      applied.state === "online"
                        ? "暂无在线会话"
                        : "暂无历史会话"
                    }
                    description={
                      applied.state === "online"
                        ? "当前没有匹配的在线认证会话，可调整账号、IP 或时间筛选。"
                        : "所选条件下没有已结束的会话记录。"
                    }
                    icon={MonitorSmartphone}
                    className="border-0 p-0 py-10 md:p-0"
                  />
                }
              />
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
    </div>
  );
}
