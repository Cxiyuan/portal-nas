"use client";

import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useApi } from "@/hooks/use-api";
import { apiFetch } from "@/lib/client/api";
import {
  CONCURRENT_LIMIT_VALUES,
  DEFAULT_CONCURRENT_LIMIT,
  MAX_CONCURRENT_LIMIT,
  MIN_CONCURRENT_LIMIT,
  SIMULTANEOUS_USE_ATTRIBUTE,
} from "@/lib/radius-limits";
import {
  normalizeRadiusUsername,
  radiusGroupNameError,
} from "@/lib/radius-username";
import type {
  RadiusAttribute,
  RadiusGroup,
  RadiusUsersResponse,
} from "@/lib/types";

const ATTRIBUTE_NAMES = [
  "Auth-Type",
  "Login-Time",
  "Expiration",
  "Session-Timeout",
  "Idle-Timeout",
  "Acct-Interim-Interval",
  "Framed-IP-Address",
  "Framed-IP-Netmask",
  "Framed-Route",
  "Filter-Id",
  "Reply-Message",
  "Class",
  "Tunnel-Type",
  "Tunnel-Medium-Type",
  "Tunnel-Private-Group-Id",
];

const OP_OPTIONS = [":=", "==", "=", "!=", "=~", "!~", ">=", "<=", "+=", "-="];

interface RadiusGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: RadiusGroup | null;
  onSaved: () => void;
}

type AttributeRow = RadiusAttribute;

function emptyAttribute(): AttributeRow {
  return { attribute: "", op: ":=", value: "" };
}

function sanitizeRows(rows: AttributeRow[]): AttributeRow[] {
  return rows
    .map((row) => ({
      attribute: row.attribute.trim(),
      op: row.op || ":=",
      value: row.value.trim(),
    }))
    .filter((row) => row.attribute || row.value)
    .filter((row) => row.attribute !== SIMULTANEOUS_USE_ATTRIBUTE);
}

function validateRows(rows: AttributeRow[]): string | null {
  for (const row of rows) {
    if (!row.attribute || !row.value) {
      return "属性名和值不能为空";
    }
    if (!/^[A-Za-z0-9-]{1,64}$/.test(row.attribute)) {
      return `属性名无效：${row.attribute}`;
    }
    if (row.value.length > 253 || /[\r\n\0]/.test(row.value)) {
      return `属性值无效：${row.attribute}`;
    }
  }
  return null;
}

export function RadiusGroupDialog({
  open,
  onOpenChange,
  group,
  onSaved,
}: RadiusGroupDialogProps) {
  const editing = Boolean(group);

  const [groupname, setGroupname] = useState("");
  const [members, setMembers] = useState<string[]>([]);
  const [checkRows, setCheckRows] = useState<AttributeRow[]>([]);
  const [replyRows, setReplyRows] = useState<AttributeRow[]>([]);
  const [concurrentLimit, setConcurrentLimit] = useState("default");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const users = useApi<RadiusUsersResponse>(
    open ? "/api/admin/radius-users?page=1&pageSize=100" : null,
    { refreshIntervalMs: 30_000 },
  );

  useEffect(() => {
    if (!open) return;
    setGroupname(group?.groupname ?? "");
    setMembers(group?.members ?? []);
    setCheckRows(
      (group?.checkAttributes ?? []).filter(
        (row) => row.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
      ),
    );
    setReplyRows(
      (group?.replyAttributes ?? []).filter(
        (row) => row.attribute !== SIMULTANEOUS_USE_ATTRIBUTE,
      ),
    );
    setConcurrentLimit(
      group?.concurrentLimit ? String(group.concurrentLimit) : "default",
    );
    setError(null);
  }, [open, group]);

  const userOptions = useMemo(
    () => users.data?.items.map((user) => user.username) ?? [],
    [users.data],
  );

  function updateRow(
    setter: (rows: AttributeRow[]) => void,
    rows: AttributeRow[],
    index: number,
    patch: Partial<AttributeRow>,
  ) {
    setter(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const normalized = normalizeRadiusUsername(groupname);
    if (!editing) {
      const nameError = radiusGroupNameError(groupname);
      if (nameError) {
        setError(nameError);
        return;
      }
    }

    const checks = sanitizeRows(checkRows);
    const replies = sanitizeRows(replyRows);
    const parsedConcurrentLimit =
      concurrentLimit === "default" ? null : Number(concurrentLimit);
    if (
      parsedConcurrentLimit !== null &&
      (!Number.isInteger(parsedConcurrentLimit) ||
        parsedConcurrentLimit < MIN_CONCURRENT_LIMIT ||
        parsedConcurrentLimit > MAX_CONCURRENT_LIMIT)
    ) {
      setError("并发在线数必须是 1-6 之间的整数");
      return;
    }
    if (
      checks.length === 0 &&
      replies.length === 0 &&
      members.length === 0 &&
      parsedConcurrentLimit === null
    ) {
      setError("用户组至少需要一个成员或一条属性");
      return;
    }
    const rowError = validateRows(checks) ?? validateRows(replies);
    if (rowError) {
      setError(rowError);
      return;
    }

    setSaving(true);
    try {
      if (editing && group) {
        await apiFetch<{ ok: boolean }>(
          `/api/admin/radius-groups/${encodeURIComponent(group.groupname)}`,
          {
            method: "PUT",
            body: JSON.stringify({
              members,
              checkAttributes: checks,
              replyAttributes: replies,
              concurrentLimit: parsedConcurrentLimit,
            }),
          },
        );
        toast.success("用户组已更新");
      } else {
        await apiFetch<{ ok: boolean }>("/api/admin/radius-groups", {
          method: "POST",
          body: JSON.stringify({
            groupname: normalized,
            members,
            checkAttributes: checks,
            replyAttributes: replies,
            concurrentLimit: parsedConcurrentLimit,
          }),
        });
        toast.success("用户组已创建");
      }
      onSaved();
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "保存失败",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!saving) onOpenChange(value);
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
        aria-describedby={undefined}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>
              {editing ? "编辑用户组" : "新增用户组"}
            </DialogTitle>
          </DialogHeader>

          <FieldGroup className="gap-5">
            <datalist id="radius-attribute-names">
              {ATTRIBUTE_NAMES.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <Field data-disabled={editing || saving}>
              <FieldLabel htmlFor="radius-group-name">组名</FieldLabel>
              <Input
                id="radius-group-name"
                value={groupname}
                onChange={(event) => setGroupname(event.target.value)}
                disabled={editing || saving}
                autoComplete="off"
                required={!editing}
              />
            </Field>

            <Field data-disabled={saving}>
              <FieldLabel htmlFor="radius-group-concurrent-limit">
                并发在线数
              </FieldLabel>
              <Select
                value={concurrentLimit}
                onValueChange={setConcurrentLimit}
                disabled={saving}
              >
                <SelectTrigger id="radius-group-concurrent-limit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="default">
                      默认（{DEFAULT_CONCURRENT_LIMIT}）
                    </SelectItem>
                    {CONCURRENT_LIMIT_VALUES.map((value) => (
                      <SelectItem key={value} value={String(value)}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                组内成员未单独设置时使用的并发在线上限（1-6）。
                个人设置优先于用户组；组与个人都未设置时默认为{" "}
                {DEFAULT_CONCURRENT_LIMIT}。
              </FieldDescription>
            </Field>

            <Field data-disabled={saving}>
              <FieldLabel>成员</FieldLabel>
              {users.loading && !users.data ? (
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Spinner />
                  加载用户
                </div>
              ) : userOptions.length === 0 ? (
                <p className="text-sm text-muted-foreground">没有可选用户</p>
              ) : (
                <div className="max-h-44 overflow-y-auto rounded-lg border p-2">
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    size="sm"
                    className="flex flex-wrap justify-start"
                    value={members}
                    onValueChange={setMembers}
                    disabled={saving}
                  >
                    {userOptions.map((username) => (
                      <ToggleGroupItem key={username} value={username}>
                        {username}
                      </ToggleGroupItem>
                    ))}
                  </ToggleGroup>
                </div>
              )}
              <FieldError>{users.error}</FieldError>
            </Field>

            <Field data-disabled={saving}>
              <FieldLabel>检查属性</FieldLabel>
              <AttributeEditor
                rows={checkRows}
                setRows={setCheckRows}
                onChange={updateRow}
                disabled={saving}
              />
            </Field>

            <Field data-disabled={saving}>
              <FieldLabel>回复属性</FieldLabel>
              <AttributeEditor
                rows={replyRows}
                setRows={setReplyRows}
                onChange={updateRow}
                disabled={saving}
              />
            </Field>

            {error ? <FieldError>{error}</FieldError> : null}
          </FieldGroup>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <Spinner data-icon /> : null}
              保存
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AttributeEditor({
  rows,
  setRows,
  onChange,
  disabled,
}: {
  rows: AttributeRow[];
  setRows: (rows: AttributeRow[]) => void;
  onChange: (
    setter: (rows: AttributeRow[]) => void,
    rows: AttributeRow[],
    index: number,
    patch: Partial<AttributeRow>,
  ) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">未设置属性</p>
      ) : (
        rows.map((row, index) => (
          <div
            key={index}
            className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_96px_minmax(0,1fr)_auto]"
          >
            <Input
              value={row.attribute}
              onChange={(event) =>
                onChange(setRows, rows, index, {
                  attribute: event.target.value,
                })
              }
              placeholder="属性名"
              list="radius-attribute-names"
              disabled={disabled}
              aria-label="属性名"
            />
            <Select
              value={row.op}
              onValueChange={(value) =>
                onChange(setRows, rows, index, { op: value })
              }
              disabled={disabled}
            >
              <SelectTrigger aria-label="操作符">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  {OP_OPTIONS.map((op) => (
                    <SelectItem key={op} value={op}>
                      {op}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Input
              value={row.value}
              onChange={(event) =>
                onChange(setRows, rows, index, { value: event.target.value })
              }
              placeholder="值"
              disabled={disabled}
              aria-label="属性值"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setRows(rows.filter((_, i) => i !== index))}
              disabled={disabled}
              aria-label="删除属性"
            >
              <Trash2 />
            </Button>
          </div>
        ))
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="self-start"
        onClick={() => setRows([...rows, emptyAttribute()])}
        disabled={disabled}
      >
        <Plus data-icon />
        添加属性
      </Button>
    </div>
  );
}
