"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Eye, EyeOff, KeyRound } from "lucide-react";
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
import { Spinner } from "@/components/ui/spinner";
import { apiFetch } from "@/lib/client/api";
import { passwordPolicyErrors } from "@/lib/password-policy";
import type { AdminUserItem } from "@/lib/types";

export function AdminUserPasswordDialog({
  open,
  onOpenChange,
  user,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AdminUserItem | null;
  onSaved: () => void;
}) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPassword("");
    setConfirmPassword("");
    setShowPassword(false);
    setSaving(false);
    setError(null);
  }, [open, user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || saving) return;
    setError(null);

    if (password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }
    const policyErrors = passwordPolicyErrors(password, user.username);
    if (policyErrors.length > 0) {
      setError(policyErrors.join("；"));
      return;
    }

    setSaving(true);
    try {
      await apiFetch<{ ok: boolean }>(
        `/api/admin/users/${encodeURIComponent(user.username)}/reset-password`,
        {
          method: "POST",
          body: JSON.stringify({ password }),
        },
      );
      toast.success("密码已重置", {
        description:
          "新密码不会再次显示，请通过安全渠道告知该账号的使用者。",
      });
      onSaved();
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "重置失败",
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-5" />
            重置密码
          </DialogTitle>
          <DialogDescription>
            为 <span className="font-mono">{user?.username}</span>{" "}
            设置新密码；接口与页面都不会回显明文。重置密码不会撤销已登录会话。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="admin-user-new-password">
                新密码
              </FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="admin-user-new-password"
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
              <FieldLabel htmlFor="admin-user-new-password-confirm">
                确认新密码
              </FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="admin-user-new-password-confirm"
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
            <Button type="submit" disabled={saving || !user}>
              {saving ? <Spinner data-icon /> : null}
              重置密码
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
