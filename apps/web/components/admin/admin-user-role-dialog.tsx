"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AlertTriangle, UserCog } from "lucide-react";
import { toast } from "sonner";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { apiFetch } from "@/lib/client/api";
import type { AdminUserItem, Role } from "@/lib/types";

export function AdminUserRoleDialog({
  open,
  onOpenChange,
  user,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AdminUserItem | null;
  onSaved: (sessionInvalidated: boolean) => void;
}) {
  const [role, setRole] = useState<Role>("auditor");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !user) return;
    setRole(user.role);
    setSaving(false);
    setError(null);
  }, [open, user]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || saving || role === user.role) return;
    setError(null);
    setSaving(true);
    try {
      const result = await apiFetch<{
        ok: boolean;
        sessionInvalidated: boolean;
      }>(`/api/admin/users/${encodeURIComponent(user.username)}`, {
        method: "PUT",
        body: JSON.stringify({ role }),
      });
      toast.success("角色已更新", {
        description: `${user.username} 现在为${role === "admin" ? "管理员" : "审计员"}。`,
      });
      onSaved(result.sessionInvalidated);
      onOpenChange(false);
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "更新失败",
      );
    } finally {
      setSaving(false);
    }
  }

  const willLoseAdmin = Boolean(
    user?.self && user.role === "admin" && role !== "admin",
  );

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
            <UserCog className="size-5" />
            修改角色
          </DialogTitle>
          <DialogDescription>
            账号 <span className="font-mono">{user?.username}</span>
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="admin-user-role-edit">角色</FieldLabel>
              <Select
                value={role}
                onValueChange={(value) => setRole(value as Role)}
                disabled={saving}
              >
                <SelectTrigger id="admin-user-role-edit">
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
          </FieldGroup>

          {willLoseAdmin ? (
            <Alert>
              <AlertTriangle />
              <AlertTitle>将失去管理员权限</AlertTitle>
              <AlertDescription>
                保存后将立即退出登录；最后一个启用的管理员不能被降级。
              </AlertDescription>
            </Alert>
          ) : null}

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
            <Button
              type="submit"
              disabled={saving || !user || role === user.role}
            >
              {saving ? <Spinner data-icon /> : null}
              保存角色
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
