"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { LucideIcon } from "lucide-react";
import {
  Check,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  MonitorSmartphone,
  Radio,
  RefreshCw,
  Save,
  UserCog,
} from "lucide-react";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useApi } from "@/hooks/use-api";
import { apiFetch } from "@/lib/client/api";
import { formatDateTime } from "@/lib/format";
import type {
  ApplyResult,
  SettingGroup,
  SettingItem,
  SettingsResponse,
} from "@/lib/types";

type ApplyKind = "zeek" | "collector" | "clickhouse-ttl";

interface GroupMeta {
  id: SettingGroup;
  title: string;
  icon: LucideIcon;
  className?: string;
  apply?: { kind: ApplyKind; label: string };
}

const GROUPS: GroupMeta[] = [
  {
    id: "radius",
    title: "RADIUS 默认参数",
    icon: UserCog,
  },
  {
    id: "clickhouse",
    title: "ClickHouse 保留策略",
    icon: Database,
    apply: { kind: "clickhouse-ttl", label: "应用保留策略" },
  },
  {
    id: "zeek",
    title: "Zeek 采集配置",
    icon: Radio,
    className: "xl:col-span-2",
    apply: { kind: "zeek", label: "保存并应用 Zeek" },
  },
  {
    id: "collector",
    title: "会话采集器",
    icon: MonitorSmartphone,
    apply: { kind: "collector", label: "保存并重启" },
  },
  {
    id: "opnsense",
    title: "OPNsense Session API",
    icon: KeyRound,
    apply: { kind: "collector", label: "保存并应用采集器" },
  },
];

const APPLY_COPY: Record<
  ApplyKind,
  { title: string; description: string; confirm: string }
> = {
  zeek: {
    title: "应用 Zeek 配置",
    description:
      "将先保存当前设置，再由运维代理读取 audit_ui.settings、生成运行配置并重启 Zeek 容器。请确认抓包网卡与 BPF 过滤器正确，抓包会短暂中断。",
    confirm: "保存并应用",
  },
  collector: {
    title: "应用会话采集器配置",
    description:
      "将先保存当前设置，再由运维代理生成采集器运行配置并重启会话采集器。重启期间在线会话的 IP 变更可能延迟同步。",
    confirm: "保存并应用",
  },
  "clickhouse-ttl": {
    title: "应用 ClickHouse 保留策略",
    description:
      "将先保存保留天数，再由运维代理对五张 audit.zeek_* 事件表执行 ALTER TABLE ... MODIFY TTL。auth_sessions 仍按合同保持 365 天。",
    confirm: "应用保留策略",
  },
};

function fieldId(key: string): string {
  return `setting-${key.replace(/[^A-Za-z0-9_-]/g, "-")}`;
}

function SourceBadge({ item }: { item: SettingItem }) {
  if (item.isSecret) {
    return (
      <Badge variant={item.configured ? "success" : "outline"}>
        {item.configured ? "已配置" : "未配置"}
      </Badge>
    );
  }
  if (item.source === "default") {
    return <Badge variant="outline">默认值</Badge>;
  }
  return <Badge variant="secondary">已保存</Badge>;
}

export function SettingsView() {
  const [items, setItems] = useState<SettingItem[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [visibleSecrets, setVisibleSecrets] = useState<Record<string, boolean>>(
    {},
  );
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState<ApplyKind | null>(null);
  const [confirmKind, setConfirmKind] = useState<ApplyKind | null>(null);

  function resetLocal(next: SettingItem[]) {
    setItems(next);
    setValues(
      Object.fromEntries(
        next
          .filter((item) => !item.isSecret)
          .map((item) => [item.key, item.value ?? ""] as const),
      ),
    );
    setSecrets({});
    setVisibleSecrets({});
  }

  const isDirty = useMemo(() => {
    if (Object.values(secrets).some((value) => value.trim() !== "")) {
      return true;
    }
    return items.some(
      (item) =>
        !item.isSecret && (values[item.key] ?? "") !== (item.value ?? ""),
    );
  }, [items, secrets, values]);

  // Keep the editor usable: polling stops while there are unsaved edits, and
  // a response that was already in flight must not overwrite them.
  const dirtyRef = useRef(false);
  dirtyRef.current = isDirty;

  const { data, error, loading, refreshing, lastUpdatedAt, refresh } =
    useApi<SettingsResponse>("/api/admin/settings", {
      refreshIntervalMs: 30_000,
      enabled: !isDirty,
    });

  useEffect(() => {
    if (data && !dirtyRef.current) resetLocal(data.items);
  }, [data]);

  const fieldsByGroup = useMemo(() => {
    const map = new Map<SettingGroup, SettingItem[]>();
    for (const item of items) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return map;
  }, [items]);

  const disabled = saving || Boolean(applying);

  async function persist({ silent = false } = {}): Promise<boolean> {
    setSaving(true);
    try {
      const payload: Record<string, string> = {};
      for (const item of items) {
        if (!item.isSecret) payload[item.key] = values[item.key] ?? "";
      }
      for (const [key, value] of Object.entries(secrets)) {
        if (value.trim()) payload[key] = value.trim();
      }

      const response = await apiFetch<SettingsResponse>(
        "/api/admin/settings",
        {
          method: "PUT",
          body: JSON.stringify({ values: payload }),
        },
      );
      resetLocal(response.items);
      if (!silent) {
        toast.success("设置已保存", {
          description: "参数已写入 audit_ui.settings，密钥不会回显。",
        });
      }
      return true;
    } catch (saveError) {
      toast.error("保存失败", {
        description:
          saveError instanceof Error ? saveError.message : "请稍后重试",
      });
      return false;
    } finally {
      setSaving(false);
    }
  }

  function handleRefresh() {
    if (isDirty) {
      toast.warning("存在未保存的修改", {
        description: "请先保存设置，再刷新加载数据库中的最新值。",
      });
      return;
    }
    refresh();
  }

  function handleLogToggle(item: SettingItem, next: string[]) {
    if (next.length === 0) {
      toast.warning("至少保留一项日志", {
        description: "Zeek 必须启用至少一种协议日志。",
      });
      return;
    }
    const ordered = (item.options ?? [])
      .map((option) => option.value)
      .filter((value) => next.includes(value));
    setValues((currentValues) => ({
      ...currentValues,
      [item.key]: ordered.join(","),
    }));
  }

  async function handleConfirmApply() {
    if (!confirmKind) return;
    const kind = confirmKind;
    setApplying(kind);
    try {
      const saved = await persist({ silent: true });
      if (!saved) {
        setConfirmKind(null);
        return;
      }
      const result = await apiFetch<ApplyResult>(
        `/api/admin/apply/${kind}`,
        { method: "POST" },
      );
      const description = result.restarted?.length
        ? `已重启 ${result.restarted.join("、")}`
        : result.tables?.length
          ? `已更新 ${result.tables.length} 张事件表的 TTL`
          : result.appliedAt
            ? `应用时间 ${formatDateTime(result.appliedAt)}`
            : "配置已应用";
      toast.success("配置已应用", { description });
      setConfirmKind(null);
    } catch (applyError) {
      toast.error("应用失败", {
        description:
          applyError instanceof Error ? applyError.message : "请稍后重试",
      });
    } finally {
      setApplying(null);
    }
  }

  function renderField(item: SettingItem) {
    const id = fieldId(item.key);
    const value = item.isSecret
      ? secrets[item.key] ?? ""
      : values[item.key] ?? "";
    const secretVisible = visibleSecrets[item.key] ?? false;

    if (item.input === "logs") {
      const selected = new Set(value.split(",").filter(Boolean));
      return (
        <Field key={item.key}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldLabel>{item.label}</FieldLabel>
            <SourceBadge item={item} />
          </div>
          <ToggleGroup
            type="multiple"
            variant="outline"
            size="sm"
            className="flex-wrap justify-start"
            value={Array.from(selected)}
            onValueChange={(next) => handleLogToggle(item, next)}
            disabled={disabled}
          >
            {(item.options ?? []).map((option) => (
              <ToggleGroupItem
                key={option.value}
                value={option.value}
                aria-label={`${item.label}：${option.label}`}
              >
                {selected.has(option.value) ? <Check /> : null}
                {option.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
      );
    }

    return (
      <Field key={item.key}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <FieldLabel htmlFor={id}>{item.label}</FieldLabel>
          <SourceBadge item={item} />
        </div>

        {item.isSecret ? (
          <InputGroup>
            <InputGroupInput
              id={id}
              type={secretVisible ? "text" : "password"}
              value={value}
              onChange={(event) =>
                setSecrets((current) => ({
                  ...current,
                  [item.key]: event.target.value,
                }))
              }
              placeholder={
                item.configured
                  ? "已配置，留空保持不变"
                  : item.placeholder ?? "未配置"
              }
              disabled={disabled}
              autoComplete="new-password"
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                onClick={() =>
                  setVisibleSecrets((current) => ({
                    ...current,
                    [item.key]: !secretVisible,
                  }))
                }
                aria-label={secretVisible ? "隐藏密钥" : "显示密钥"}
              >
                {secretVisible ? <EyeOff /> : <Eye />}
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        ) : (
          <Input
            id={id}
            type={item.input === "number" ? "number" : "text"}
            min={item.input === "number" ? item.min : undefined}
            max={item.input === "number" ? item.max : undefined}
            step={item.input === "number" ? 1 : undefined}
            value={value}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                [item.key]: event.target.value,
              }))
            }
            placeholder={item.placeholder}
            disabled={disabled}
          />
        )}
      </Field>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="系统设置"
        eyebrow="系统管理"
        live={{
          lastUpdatedAt,
          refreshing,
          paused: isDirty,
          intervalMs: 30_000,
        }}
        actions={
          <>
            {isDirty ? <Badge variant="warning">有未保存修改</Badge> : null}
            <Button
              size="sm"
              onClick={() => void persist()}
              disabled={!isDirty || disabled}
            >
              {saving ? <Spinner data-icon /> : <Save data-icon />}
              保存设置
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleRefresh}
                  disabled={loading || disabled}
                >
                  {loading ? <Spinner data-icon /> : <RefreshCw data-icon />}
                  刷新
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                从数据库重新加载设置（存在未保存修改时会被阻止）
              </TooltipContent>
            </Tooltip>
          </>
        }
      />

      {error && items.length === 0 ? (
        <ErrorState message={error} onRetry={refresh} />
      ) : null}

      {items.length === 0 && !error && loading ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {Array.from({ length: 4 }).map((_, index) => (
            <Skeleton key={index} className="h-[260px] rounded-xl" />
          ))}
        </div>
      ) : null}

      {items.length === 0 && !error && !loading ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>暂无设置项</EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : null}

      {items.length > 0 ? (
        <div className="grid gap-4 xl:grid-cols-2">
          {GROUPS.map((group) => {
            const fields = fieldsByGroup.get(group.id) ?? [];
            if (fields.length === 0) return null;
            const Icon = group.icon;
            const apply = group.apply;
            return (
              <Card key={group.id} className={group.className}>
                <CardHeader className="flex flex-row items-start justify-between gap-4">
                  <div className="flex items-start gap-3">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                      <Icon className="size-5" />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <CardTitle className="text-base">{group.title}</CardTitle>
                    </div>
                  </div>
                  {apply ? (
                    <Button
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setConfirmKind(apply.kind)}
                      disabled={disabled}
                    >
                      {applying === apply.kind ? <Spinner data-icon /> : null}
                      {apply.label}
                    </Button>
                  ) : null}
                </CardHeader>
                <CardContent>
                  <FieldGroup className="gap-5">
                    {fields.map((item) => renderField(item))}
                  </FieldGroup>
                </CardContent>
              </Card>
            );
          })}
        </div>
      ) : null}

      <ConfirmDialog
        open={Boolean(confirmKind)}
        onOpenChange={(open) => {
          if (!open && !applying) setConfirmKind(null);
        }}
        title={confirmKind ? APPLY_COPY[confirmKind].title : "应用配置"}
        description={
          confirmKind ? APPLY_COPY[confirmKind].description : ""
        }
        confirmLabel={
          confirmKind ? APPLY_COPY[confirmKind].confirm : "确认应用"
        }
        loading={Boolean(applying) || saving}
        onConfirm={handleConfirmApply}
      />
    </div>
  );
}
