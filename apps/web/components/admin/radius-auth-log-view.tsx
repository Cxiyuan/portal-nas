"use client";

import { useMemo, useState } from "react";
import type { FormEvent } from "react";
import { FileClock, RefreshCw, RotateCcw, Search } from "lucide-react";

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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useApi } from "@/hooks/use-api";
import { buildQuery } from "@/lib/client/api";
import { formatDateTime, formatNumber } from "@/lib/format";
import type { RadiusAuthLogResponse } from "@/lib/types";

const RANGE_OPTIONS = [
  { value: "1h", label: "最近 1 小时" },
  { value: "24h", label: "最近 24 小时" },
  { value: "7d", label: "最近 7 天" },
  { value: "30d", label: "最近 30 天" },
  { value: "all", label: "全部" },
];

export function RadiusAuthLogView() {
  const [qDraft, setQDraft] = useState("");
  const [replyDraft, setReplyDraft] = useState("all");
  const [rangeDraft, setRangeDraft] = useState("24h");

  const [q, setQ] = useState("");
  const [reply, setReply] = useState("all");
  const [range, setRange] = useState("24h");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  const url = useMemo(
    () =>
      `/api/admin/radius-auth-log${buildQuery({
        q,
        reply: reply === "all" ? undefined : reply,
        range,
        page,
        pageSize,
      })}`,
    [q, reply, range, page, pageSize],
  );
  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<RadiusAuthLogResponse>(url, { refreshIntervalMs: 5_000 });

  function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQ(qDraft.trim());
    setReply(replyDraft);
    setRange(rangeDraft);
    setPage(1);
  }

  function handleReset() {
    setQDraft("");
    setReplyDraft("all");
    setRangeDraft("24h");
    setQ("");
    setReply("all");
    setRange("24h");
    setPage(1);
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="认证日志"
        eyebrow="认证管理"
        live={{ lastUpdatedAt, refreshing, intervalMs: 5_000 }}
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={loading}
          >
            <RefreshCw data-icon />
            刷新
          </Button>
        }
      />

      <Card>
        <CardHeader className="flex flex-col gap-4">
          <CardTitle className="text-base">认证日志</CardTitle>
          <form onSubmit={handleSearch}>
            <FieldGroup className="flex flex-col gap-3 lg:flex-row lg:items-end">
              <Field className="w-full lg:max-w-sm">
                <FieldLabel htmlFor="auth-log-search">用户名</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <Search />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="auth-log-search"
                    value={qDraft}
                    onChange={(event) => setQDraft(event.target.value)}
                    placeholder="支持部分匹配"
                  />
                </InputGroup>
              </Field>
              <Field className="w-full lg:w-44">
                <FieldLabel htmlFor="auth-log-reply">结果</FieldLabel>
                <Select value={replyDraft} onValueChange={setReplyDraft}>
                  <SelectTrigger id="auth-log-reply">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="all">全部</SelectItem>
                      <SelectItem value="Access-Accept">Accept</SelectItem>
                      <SelectItem value="Access-Reject">Reject</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field className="w-full lg:w-44">
                <FieldLabel htmlFor="auth-log-range">时间范围</FieldLabel>
                <Select value={rangeDraft} onValueChange={setRangeDraft}>
                  <SelectTrigger id="auth-log-range">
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
                日志列表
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
                    <TableHead>用户名</TableHead>
                    <TableHead>结果</TableHead>
                    <TableHead>Class</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <TableSkeletonRows columns={4} />
                </TableBody>
              </Table>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>时间</TableHead>
                    <TableHead>用户名</TableHead>
                    <TableHead>结果</TableHead>
                    <TableHead>Class</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.items.length ?? 0) === 0 ? (
                    <TableRow>
                      <TableCell colSpan={4} className="p-0">
                        <EmptyState
                          title="没有认证记录"
                          description="请调整筛选条件后重试。"
                          icon={FileClock}
                          className="border-0 p-0 py-12 md:p-0"
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    data?.items.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell className="whitespace-nowrap text-sm">
                          {formatDateTime(entry.authdate)}
                        </TableCell>
                        <TableCell className="max-w-[260px] truncate font-mono text-xs font-medium">
                          {entry.username}
                        </TableCell>
                        <TableCell>
                          {entry.reply === "Access-Accept" ? (
                            <Badge variant="success">Accept</Badge>
                          ) : entry.reply === "Access-Reject" ? (
                            <Badge variant="destructive">Reject</Badge>
                          ) : (
                            <Badge variant="outline">{entry.reply}</Badge>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[220px] truncate font-mono text-xs text-muted-foreground">
                          {entry.class ?? "—"}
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
    </div>
  );
}
