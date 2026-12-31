"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Eye, EyeOff, ShieldCheck } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { passwordPolicyErrors } from "@/lib/password-policy";
import type { Role } from "@/lib/types";

const USERNAME_PATTERN = /^[A-Za-z0-9._-]+$/;

export function AdminUserDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [role, setRole] = useState<Role>("auditor");
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUsername("");
    setPassword("");
    setConfirmPassword("");
    setRole("auditor");
    setShowPassword(false);
    setError(null);
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setError(null);

    const normalized = username.trim();
    if (!USERNAME_PATTERN.test(normalized) || normalized.length > 64) {
      setError("用户名仅支持字母、数字、点、下划线和中划线，长度 1-64");
      return;
    }
    if (password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }
    const policyErrors = passwordPolicyErrors(password, normalized);
    if (policyErrors.length > 0) {
      setError(policyErrors.join("；"));
      return;
    }

    setSaving(true);
    try {
      await apiFetch<{ ok: boolean; username: string }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ username: normalized, password, role }),
      });
      toast.success("控制台账号已创建", {
        description: `${normalized} 已创建；请通过安全渠道告知初始密码。`,
      });
      onSaved();
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "创建失败",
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
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldCheck className="size-5" />
            新增控制台账号
          </DialogTitle>
          <DialogDescription>
            该账号仅用于登录本控制台，与 RADIUS 用户无关。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="admin-user-username">用户名</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="admin-user-username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="例如 ops-admin"
                  autoComplete="off"
                  required
                  maxLength={64}
                />
              </InputGroup>
            </Field>

            <Field>
              <FieldLabel htmlFor="admin-user-role">角色</FieldLabel>
              <Select
                value={role}
                onValueChange={(value) => setRole(value as Role)}
                disabled={saving}
              >
                <SelectTrigger id="admin-user-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="auditor">审计员</SelectItem>
                    <SelectItem value="admin">管理员</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>
                审计员只读；管理员可访问系统管理与认证管理。
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="admin-user-password">初始密码</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="admin-user-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={256}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>
                至少 12 位；不能使用 admin123、用户名本身或纯数字。
              </FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="admin-user-password-confirm">
                确认密码
              </FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="admin-user-password-confirm"
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  autoComplete="new-password"
                  required
                  minLength={12}
                  maxLength={256}
                />
              </InputGroup>
            </Field>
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
              创建账号
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
