"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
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
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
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
import { apiFetch } from "@/lib/client/api";
import {
  CONCURRENT_LIMIT_VALUES,
  DEFAULT_CONCURRENT_LIMIT,
  MAX_CONCURRENT_LIMIT,
  MIN_CONCURRENT_LIMIT,
} from "@/lib/radius-limits";
import {
  normalizeRadiusUsername,
  radiusUsernameError,
} from "@/lib/radius-username";
import type { RadiusUser } from "@/lib/types";

interface TimeoutDefaults {
  sessionTimeout: number | null;
  idleTimeout: number | null;
  interimInterval: number | null;
}

interface RadiusUserDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: RadiusUser | null;
  defaults: TimeoutDefaults;
  onSaved: () => void;
}

type InvalidField =
  | "username"
  | "password"
  | "timeouts"
  | "concurrentLimit"
  | null;

function timeoutText(value: number | null): string {
  return value && value > 0 ? String(value) : "";
}

function parseTimeout(
  value: string,
  label: string,
  max: number,
): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const number = Number(trimmed);
  if (!Number.isInteger(number) || number < 0 || number > max) {
    throw new Error(`${label}必须是 0-${max} 之间的整数`);
  }
  return number;
}

export function RadiusUserDialog({
  open,
  onOpenChange,
  user,
  defaults,
  onSaved,
}: RadiusUserDialogProps) {
  const editing = Boolean(user);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [sessionTimeout, setSessionTimeout] = useState("");
  const [idleTimeout, setIdleTimeout] = useState("");
  const [interimInterval, setInterimInterval] = useState("");
  const [concurrentLimit, setConcurrentLimit] = useState("inherit");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalidField, setInvalidField] = useState<InvalidField>(null);

  useEffect(() => {
    if (!open) return;
    setUsername(user?.username ?? "");
    setPassword("");
    setShowPassword(false);
    setError(null);
    setInvalidField(null);
    setSessionTimeout(
      timeoutText(user ? user.sessionTimeout : defaults.sessionTimeout),
    );
    setIdleTimeout(
      timeoutText(user ? user.idleTimeout : defaults.idleTimeout),
    );
    setInterimInterval(
      timeoutText(user ? user.interimInterval : defaults.interimInterval),
    );
    setConcurrentLimit(
      user?.concurrentLimit ? String(user.concurrentLimit) : "inherit",
    );
  }, [open, user, defaults.sessionTimeout, defaults.idleTimeout, defaults.interimInterval]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setInvalidField(null);

    const normalizedUsername = normalizeRadiusUsername(username);
    if (!editing) {
      const usernameError = radiusUsernameError(username);
      if (usernameError) {
        setInvalidField("username");
        setError(usernameError);
        return;
      }
      if (!password) {
        setInvalidField("password");
        setError("新建用户时必须设置密码");
        return;
      }
    }
    if (password && password.length > 128) {
      setInvalidField("password");
      setError("密码长度不能超过 128");
      return;
    }

    let parsedSession: number | null = null;
    let parsedIdle: number | null = null;
    let parsedInterim: number | null = null;
    try {
      parsedSession = parseTimeout(sessionTimeout, "会话超时", 86400);
      parsedIdle = parseTimeout(idleTimeout, "空闲超时", 86400);
      parsedInterim = parseTimeout(interimInterval, "计费更新间隔", 3600);
    } catch (validationError) {
      setInvalidField("timeouts");
      setError(
        validationError instanceof Error
          ? validationError.message
          : "超时参数无效",
      );
      return;
    }

    const parsedConcurrentLimit =
      concurrentLimit === "inherit" ? null : Number(concurrentLimit);
    if (
      parsedConcurrentLimit !== null &&
      (!Number.isInteger(parsedConcurrentLimit) ||
        parsedConcurrentLimit < MIN_CONCURRENT_LIMIT ||
        parsedConcurrentLimit > MAX_CONCURRENT_LIMIT)
    ) {
      setInvalidField("concurrentLimit");
      setError("并发在线数必须是 1-6 之间的整数");
      return;
    }

    setSaving(true);
    try {
      if (editing && user) {
        await apiFetch<{ ok: boolean }>(
          `/api/admin/radius-users/${encodeURIComponent(user.username)}`,
          {
            method: "PUT",
            body: JSON.stringify({
              password: password || undefined,
              sessionTimeout: parsedSession,
              idleTimeout: parsedIdle,
              interimInterval: parsedInterim,
              concurrentLimit: parsedConcurrentLimit,
            }),
          },
        );
        toast.success("RADIUS 用户已更新", {
          description: password
            ? "密码、超时参数与并发在线数已保存，新的认证将使用新密码。"
            : "超时参数与并发在线数已保存。",
        });
      } else {
        await apiFetch<{ ok: boolean }>("/api/admin/radius-users", {
          method: "POST",
          body: JSON.stringify({
            username: normalizedUsername,
            password,
            sessionTimeout: parsedSession,
            idleTimeout: parsedIdle,
            interimInterval: parsedInterim,
            concurrentLimit: parsedConcurrentLimit,
          }),
        });
        toast.success("RADIUS 用户已创建", {
          description: `${normalizedUsername} 已写入 radcheck / radreply。`,
        });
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
      <DialogContent className="sm:max-w-xl" aria-describedby={undefined}>
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>
              {editing ? "编辑 RADIUS 用户" : "新增 RADIUS 用户"}
            </DialogTitle>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field
              data-disabled={editing || saving}
              data-invalid={invalidField === "username"}
            >
              <FieldLabel htmlFor="radius-username">用户名</FieldLabel>
              <Input
                id="radius-username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="例如 zhangsan、张三 或 user@corp"
                disabled={editing || saving}
                autoComplete="off"
                required={!editing}
                aria-invalid={invalidField === "username"}
              />
            </Field>

            <Field
              data-disabled={saving}
              data-invalid={invalidField === "password"}
            >
              <FieldLabel htmlFor="radius-password">密码</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="radius-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={
                    editing ? "留空则不修改当前密码" : "设置登录密码"
                  }
                  disabled={saving}
                  autoComplete="new-password"
                  required={!editing}
                  aria-invalid={invalidField === "password"}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    variant="ghost"
                    size="icon-sm"
                    disabled={saving}
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
            </Field>

            <Field
              data-disabled={saving}
              data-invalid={invalidField === "concurrentLimit"}
            >
              <FieldLabel htmlFor="radius-concurrent-limit">
                并发在线数
              </FieldLabel>
              <Select
                value={concurrentLimit}
                onValueChange={setConcurrentLimit}
                disabled={saving}
              >
                <SelectTrigger
                  id="radius-concurrent-limit"
                  aria-invalid={invalidField === "concurrentLimit"}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="inherit">
                      跟随用户组 / 默认（{DEFAULT_CONCURRENT_LIMIT}）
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
                该账号同时允许在线的会话上限（1-6）。个人设置优先于用户组；
                未设置时使用用户组设置，否则默认为 {DEFAULT_CONCURRENT_LIMIT}。
              </FieldDescription>
            </Field>

            <div className="grid gap-4 sm:grid-cols-3">
              <Field
                data-disabled={saving}
                data-invalid={invalidField === "timeouts"}
              >
                <FieldLabel htmlFor="radius-session-timeout">
                  会话超时
                </FieldLabel>
                <Input
                  id="radius-session-timeout"
                  type="number"
                  min={0}
                  max={86400}
                  step={1}
                  value={sessionTimeout}
                  onChange={(event) => setSessionTimeout(event.target.value)}
                  placeholder="0 或留空"
                  disabled={saving}
                  aria-invalid={invalidField === "timeouts"}
                />
              </Field>
              <Field
                data-disabled={saving}
                data-invalid={invalidField === "timeouts"}
              >
                <FieldLabel htmlFor="radius-idle-timeout">空闲超时</FieldLabel>
                <Input
                  id="radius-idle-timeout"
                  type="number"
                  min={0}
                  max={86400}
                  step={1}
                  value={idleTimeout}
                  onChange={(event) => setIdleTimeout(event.target.value)}
                  placeholder="0 或留空"
                  disabled={saving}
                  aria-invalid={invalidField === "timeouts"}
                />
              </Field>
              <Field
                data-disabled={saving}
                data-invalid={invalidField === "timeouts"}
              >
                <FieldLabel htmlFor="radius-interim">计费间隔</FieldLabel>
                <Input
                  id="radius-interim"
                  type="number"
                  min={0}
                  max={3600}
                  step={1}
                  value={interimInterval}
                  onChange={(event) => setInterimInterval(event.target.value)}
                  placeholder="0 或留空"
                  disabled={saving}
                  aria-invalid={invalidField === "timeouts"}
                />
              </Field>
            </div>
          </FieldGroup>

          {error ? <FieldError>{error}</FieldError> : null}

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
              {editing ? "保存修改" : "创建用户"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
