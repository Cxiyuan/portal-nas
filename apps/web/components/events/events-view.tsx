"use client";

import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Download,
  Globe2,
  Network,
  RefreshCw,
  RotateCcw,
  Search,
  Target,
  UserRound,
} from "lucide-react";
import { toast } from "sonner";

import { EventsTable } from "@/components/events/events-table";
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useApi } from "@/hooks/use-api";
import { buildQuery, downloadCsv, beijingInputToIso } from "@/lib/client/api";
import { isEventType } from "@/lib/event-meta";
import { formatNumber } from "@/lib/format";
import { RANGE_OPTIONS } from "@/lib/range-options";
import type { EventType, EventsResponse } from "@/lib/types";

type IdentityFilter = "" | "mapped" | "unmapped";

interface FilterState {
  type: "" | EventType;
  identity: IdentityFilter;
  account: string;
  ip: string;
  serverIp: string;
  domain: string;
  q: string;
  order: "asc" | "desc";
  range: string;
  from: string;
  to: string;
}

export function EventsView() {
  const searchParams = useSearchParams();

  const initial = useMemo<FilterState>(() => {
    const typeParam = searchParams.get("type");
    const identityParam = searchParams.get("identity");
    const rangeParam = searchParams.get("range");
    return {
      type: isEventType(typeParam) ? typeParam : "",
      identity:
        identityParam === "mapped" || identityParam === "unmapped"
          ? identityParam
          : "",
      account: searchParams.get("account") ?? "",
      ip: searchParams.get("ip") ?? "",
      serverIp: searchParams.get("serverIp") ?? "",
      domain: searchParams.get("domain") ?? "",
      q: searchParams.get("q") ?? "",
      order: searchParams.get("order") === "asc" ? "asc" : "desc",
      range:
        RANGE_OPTIONS.find((option) => option.value === rangeParam)?.value ??
        "24h",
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
    return { range: applied.range };
  }, [applied.from, applied.to, applied.range]);

  const url = useMemo(
    () =>
      `/api/events${buildQuery({
        type: applied.type || undefined,
        identity: applied.identity || undefined,
        account: applied.account,
        ip: applied.ip,
        serverIp: applied.serverIp,
        domain: applied.domain,
        q: applied.q,
        order: applied.order,
        page,
        pageSize,
        ...timeParams,
      })}`,
    [applied, page, pageSize, timeParams],
  );

  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<EventsResponse>(url, { refreshIntervalMs: 10_000 });

  function validateTimeRange(): boolean {
    if (Boolean(draft.from) !== Boolean(draft.to)) {
      toast.warning("请完整填写时间范围", {
        description: "自定义开始时间与结束时间需要同时填写。",
      });
      return false;
    }
    return true;
  }

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validateTimeRange()) return;
    setApplied({
      ...draft,
      account: draft.account.trim(),
      ip: draft.ip.trim(),
      serverIp: draft.serverIp.trim(),
      domain: draft.domain.trim(),
      q: draft.q.trim(),
    });
    setPage(1);
  }

  function handleReset() {
    const next: FilterState = {
      type: "",
      identity: "",
      account: "",
      ip: "",
      serverIp: "",
      domain: "",
      q: "",
      order: "desc",
      range: "24h",
      from: "",
      to: "",
    };
    setDraft(next);
    setApplied(next);
    setPage(1);
  }

  function handleTypeChange(value: string) {
    if (!value) return;
    const type: "" | EventType = isEventType(value) ? value : "";
    setDraft((current) => ({ ...current, type }));
    setApplied((current) => ({ ...current, type }));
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
        `/api/export/events${buildQuery({
          type: applied.type || undefined,
          identity: applied.identity || undefined,
          account: applied.account,
          ip: applied.ip,
          serverIp: applied.serverIp,
          domain: applied.domain,
          q: applied.q,
          order: applied.order,
          ...timeParams,
        })}`,
        "events.csv",
      );
      if (result.truncated) {
        toast.warning("导出已截断", {
          description: "结果超过 50,000 条，文件只包含前 50,000 条。",
        });
      } else {
        toast.success("导出已开始", {
          description: "CSV 文件将自动下载，单次最多 50,000 条。",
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
        title="事件检索"
        eyebrow="审计工作台"
        live={{ lastUpdatedAt, refreshing, intervalMs: 10_000 }}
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
              <CardTitle className="text-base">事件检索</CardTitle>
            </div>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={draft.type || "all"}
              onValueChange={handleTypeChange}
            >
              <ToggleGroupItem value="all">全部</ToggleGroupItem>
              <ToggleGroupItem value="dns">DNS</ToggleGroupItem>
              <ToggleGroupItem value="tls">TLS</ToggleGroupItem>
              <ToggleGroupItem value="http">HTTP</ToggleGroupItem>
              <ToggleGroupItem value="quic">QUIC</ToggleGroupItem>
            </ToggleGroup>
          </div>

          <form onSubmit={handleSearch}>
            <FieldGroup className="grid gap-3 lg:grid-cols-12">
              <Field className="lg:col-span-2">
                <FieldLabel htmlFor="event-account">账号</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <UserRound />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="event-account"
                    placeholder="完整账号"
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
              <Field className="lg:col-span-2">
                <FieldLabel htmlFor="event-ip">来源 IP</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Network />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="event-ip"
                    placeholder="精确 IP"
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
                <FieldLabel htmlFor="event-server-ip">目标 IP</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Target />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="event-server-ip"
                    placeholder="精确 IP"
                    value={draft.serverIp}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        serverIp: event.target.value,
                      }))
                    }
                  />
                </InputGroup>
              </Field>
              <Field className="lg:col-span-2">
                <FieldLabel htmlFor="event-domain">域名 / 主机</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Globe2 />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="event-domain"
                    placeholder="DNS qname / SNI / Host"
                    value={draft.domain}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        domain: event.target.value,
                      }))
                    }
                  />
                </InputGroup>
              </Field>
              <Field className="lg:col-span-4">
                <FieldLabel htmlFor="event-q">关键词</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="event-q"
                    placeholder="匹配主机、请求目标、User-Agent 等"
                    value={draft.q}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        q: event.target.value,
                      }))
                    }
                  />
                </InputGroup>
              </Field>

              <Field className="lg:col-span-2">
                <FieldLabel>关联状态</FieldLabel>
                <Select
                  value={draft.identity || "all"}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      identity:
                        value === "mapped" || value === "unmapped"
                          ? value
                          : "",
                    }))
                  }
                >
                  <SelectTrigger aria-label="关联状态">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部事件</SelectItem>
                      <SelectItem value="mapped">已关联账号</SelectItem>
                      <SelectItem value="unmapped">仅未关联</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field className="lg:col-span-2">
                <FieldLabel>排序</FieldLabel>
                <Select
                  value={draft.order}
                  onValueChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      order: value === "asc" ? "asc" : "desc",
                    }))
                  }
                >
                  <SelectTrigger aria-label="排序方式">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="desc">最新优先</SelectItem>
                      <SelectItem value="asc">最早优先</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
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
                      {RANGE_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field className="lg:col-span-6">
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
                事件列表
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
                    <TableHead>时间</TableHead>
                    <TableHead>类型</TableHead>
                    <TableHead>账号</TableHead>
                    <TableHead>来源 IP</TableHead>
                    <TableHead>域名 / 主机</TableHead>
                    <TableHead className="hidden lg:table-cell">
                      目标 / 请求
                    </TableHead>
                    <TableHead className="hidden xl:table-cell">详情</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={7} />
                </TableBody>
              </Table>
            ) : (
              <EventsTable
                items={data?.items ?? []}
                emptyState={
                  <EmptyState
                    title="没有匹配的事件"
                    description="可调整账号、来源/目标 IP、域名、关键词或时间范围后重试。未关联事件可单独筛选。"
                    icon={Search}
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
              pageSizeOptions={[20, 50, 100, 200]}
              disabled={loading}
            />
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
