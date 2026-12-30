"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  LogOut,
} from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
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
import type { LoginResponse } from "@/lib/types";

export function ChangePasswordForm({
  username,
  required,
}: {
  username: string;
  required: boolean;
}) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setError(null);

    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致");
      return;
    }
    const policyErrors = passwordPolicyErrors(newPassword, username);
    if (policyErrors.length > 0) {
      setError(policyErrors.join("；"));
      return;
    }

    setLoading(true);
    try {
      await apiFetch<LoginResponse>("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setDone(true);
      router.refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "修改密码失败",
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear the local session view regardless of network state.
    }
    router.replace("/login");
    router.refresh();
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="gap-2">
          <CardTitle className="flex items-center gap-2 text-2xl">
            <KeyRound className="size-6" />
            修改密码
          </CardTitle>
          <CardDescription>
            账号 <span className="font-medium">{username}</span>
            {required
              ? " 仍在使用默认密码，修改后才能继续使用其他功能。"
              : "。更新后当前会话保持登录。"}
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-6">
          {required && !done ? (
            <Alert>
              <AlertCircle />
              <AlertTitle>需要先修改默认密码</AlertTitle>
              <AlertDescription>
                默认密码仅用于首次登录。请设置一个至少 12 位、非纯数字且不与用户名相同的新密码。
              </AlertDescription>
            </Alert>
          ) : null}

          {done ? (
            <div className="flex flex-col gap-4">
              <Alert>
                <CheckCircle2 />
                <AlertTitle>密码已更新</AlertTitle>
                <AlertDescription>
                  新密码已生效，后续请使用新密码登录；当前会话无需重新登录。
                </AlertDescription>
              </Alert>
              <Button
                type="button"
                size="lg"
                className="w-full"
                onClick={() => {
                  router.replace("/dashboard");
                  router.refresh();
                }}
              >
                进入控制台
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="flex flex-col gap-5">
              <FieldGroup className="gap-5">
                <Field>
                  <FieldLabel htmlFor="current-password">当前密码</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <Lock />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="current-password"
                      name="current-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      placeholder="请输入当前密码"
                      value={currentPassword}
                      onChange={(event) =>
                        setCurrentPassword(event.target.value)
                      }
                      required
                    />
                  </InputGroup>
                </Field>

                <Field>
                  <FieldLabel htmlFor="new-password">新密码</FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <KeyRound />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="new-password"
                      name="new-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      placeholder="请输入新密码"
                      value={newPassword}
                      onChange={(event) => setNewPassword(event.target.value)}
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
                  <FieldLabel htmlFor="confirm-password">
                    确认新密码
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <KeyRound />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="confirm-password"
                      name="confirm-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="new-password"
                      placeholder="请再次输入新密码"
                      value={confirmPassword}
                      onChange={(event) =>
                        setConfirmPassword(event.target.value)
                      }
                      required
                      minLength={12}
                      maxLength={256}
                    />
                  </InputGroup>
                </Field>
              </FieldGroup>

              {error ? (
                <Alert variant="destructive">
                  <AlertCircle />
                  <AlertTitle>修改失败</AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}

              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={loading}
              >
                {loading ? <Spinner data-icon /> : null}
                {loading ? "正在保存..." : "保存新密码"}
              </Button>
            </form>
          )}

          <Button
            type="button"
            variant="ghost"
            className="w-full"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
          >
            {loggingOut ? <Spinner data-icon /> : <LogOut data-icon />}
            退出登录
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
