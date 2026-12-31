"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
} from "lucide-react";
import { toast } from "sonner";

import { CopyButton } from "@/components/copy-button";
import { PageHeader } from "@/components/page-header";
import { ErrorState } from "@/components/states";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { useApi } from "@/hooks/use-api";
import { apiFetch } from "@/lib/client/api";
import type {
  MfaEnableResponse,
  MfaSetupResponse,
  MfaStatusResponse,
} from "@/lib/types";

type SetupStage = "password" | "verify" | "recovery";

function downloadRecoveryCodes(username: string, codes: string[]) {
  const content = [
    "办公网认证审计控制台 - 两步验证恢复码",
    `账号：${username}`,
    "每个恢复码只能使用一次，请离线妥善保管。",
    "",
    ...codes,
    "",
  ].join("\n");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  const safeUsername = username.replace(/[^A-Za-z0-9._-]/g, "_");
  link.download = `audit-mfa-recovery-${safeUsername}.txt`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function MfaSettings({ username }: { username: string }) {
  const { data, error, loading, refresh } = useApi<MfaStatusResponse>(
    "/api/auth/mfa",
  );

  const [setupOpen, setSetupOpen] = useState(false);
  const [stage, setStage] = useState<SetupStage>("password");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [code, setCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [disableOpen, setDisableOpen] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [disableCode, setDisableCode] = useState("");
  const [showDisablePassword, setShowDisablePassword] = useState(false);
  const [disableBusy, setDisableBusy] = useState(false);
  const [disableError, setDisableError] = useState<string | null>(null);

  function resetSetupState() {
    setStage("password");
    setPassword("");
    setShowPassword(false);
    setSetup(null);
    setCode("");
    setRecoveryCodes(null);
    setSetupError(null);
  }

  function handleSetupOpenChange(open: boolean) {
    if (setupBusy) return;
    if (!open) {
      const hadPendingSetup = stage !== "password";
      resetSetupState();
      if (hadPendingSetup) refresh();
    }
    setSetupOpen(open);
  }

  function handleDisableOpenChange(open: boolean) {
    if (disableBusy) return;
    setDisableOpen(open);
    if (!open) {
      setDisablePassword("");
      setDisableCode("");
      setShowDisablePassword(false);
      setDisableError(null);
    }
  }

  async function startSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (setupBusy) return;
    setSetupError(null);
    setSetupBusy(true);
    try {
      const result = await apiFetch<MfaSetupResponse>("/api/auth/mfa/setup", {
        method: "POST",
        body: JSON.stringify({ currentPassword: password }),
      });
      setSetup(result);
      setPassword("");
      setStage("verify");
    } catch (requestError) {
      setSetupError(
        requestError instanceof Error ? requestError.message : "生成失败",
      );
    } finally {
      setSetupBusy(false);
    }
  }

  async function confirmSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (setupBusy) return;
    setSetupError(null);
    setSetupBusy(true);
    try {
      const result = await apiFetch<MfaEnableResponse>(
        "/api/auth/mfa/enable",
        {
          method: "POST",
          body: JSON.stringify({ code: code.trim() }),
        },
      );
      setRecoveryCodes(result.recoveryCodes);
      setCode("");
      setSetup(null);
      setStage("recovery");
      refresh();
    } catch (requestError) {
      setSetupError(
        requestError instanceof Error ? requestError.message : "启用失败",
      );
    } finally {
      setSetupBusy(false);
    }
  }

  async function disableMfa(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disableBusy) return;
    setDisableError(null);
    setDisableBusy(true);
    try {
      await apiFetch<{ ok: boolean }>("/api/auth/mfa/disable", {
        method: "POST",
        body: JSON.stringify({
          currentPassword: disablePassword,
          code: disableCode.trim(),
        }),
      });
      toast.success("两步验证已关闭", {
        description: "下次登录将仅要求密码。建议尽快重新启用。",
      });
      setDisableOpen(false);
      setDisablePassword("");
      setDisableCode("");
      setShowDisablePassword(false);
      setDisableError(null);
      refresh();
    } catch (requestError) {
      setDisableError(
        requestError instanceof Error ? requestError.message : "关闭失败",
      );
    } finally {
      setDisableBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="安全设置"
        eyebrow="账号安全"
        description="维护当前控制台账号（audit_ui.users）的两步验证。"
      />

      {error ? <ErrorState message={error} onRetry={refresh} /> : null}

      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex flex-col gap-1.5">
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="size-4" />
              两步验证（TOTP）
            </CardTitle>
            <CardDescription>
              使用认证器应用生成 6 位动态验证码；恢复码仅用于应急登录。
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={refresh}>
              {loading ? <Spinner data-icon /> : <RefreshCw data-icon />}
              刷新
            </Button>
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-5">
          {loading && !data ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner /> 正在读取两步验证状态...
            </div>
          ) : data ? (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="flex flex-col gap-1 rounded-lg border p-3">
                  <span className="text-xs text-muted-foreground">状态</span>
                  {data.enabled ? (
                    <Badge variant="success" className="w-fit">
                      已启用
                    </Badge>
                  ) : data.setupPending ? (
                    <Badge variant="warning" className="w-fit">
                      绑定未完成
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="w-fit">
                      未启用
                    </Badge>
                  )}
                </div>
                <div className="flex flex-col gap-1 rounded-lg border p-3">
                  <span className="text-xs text-muted-foreground">
                    剩余恢复码
                  </span>
                  <span className="text-sm font-medium tabular-nums">
                    {data.enabled ? data.recoveryCodesRemaining : "—"}
                  </span>
                </div>
                <div className="flex flex-col gap-1 rounded-lg border p-3">
                  <span className="text-xs text-muted-foreground">
                    当前账号
                  </span>
                  <span className="truncate font-mono text-sm font-medium">
                    {username}
                  </span>
                </div>
              </div>

              {data.setupPending ? (
                <Alert>
                  <AlertTriangle />
                  <AlertTitle>存在未完成的绑定</AlertTitle>
                  <AlertDescription>
                    重新点击“启用两步验证”会生成新的密钥，旧二维码随即失效。
                  </AlertDescription>
                </Alert>
              ) : null}

              {data.enabled ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    onClick={() => {
                      handleDisableOpenChange(true);
                    }}
                  >
                    <ShieldOff data-icon />
                    关闭两步验证
                  </Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    onClick={() => {
                      resetSetupState();
                      setSetupOpen(true);
                    }}
                  >
                    <ShieldCheck data-icon />
                    {data.setupPending ? "重新生成二维码" : "启用两步验证"}
                  </Button>
                </div>
              )}
            </>
          ) : null}
        </CardContent>
      </Card>

      <Dialog open={setupOpen} onOpenChange={handleSetupOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>启用两步验证</DialogTitle>
            <DialogDescription>
              {stage === "password"
                ? "先确认当前密码，再扫描二维码。"
                : stage === "verify"
                  ? "扫描二维码后输入认证器生成的 6 位验证码。"
                  : "请立即保存恢复码，关闭后将无法再次查看。"}
            </DialogDescription>
          </DialogHeader>

          {stage === "password" ? (
            <form onSubmit={startSetup} className="flex flex-col gap-5">
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="mfa-setup-password">
                    当前密码
                  </FieldLabel>
                  <InputGroup>
                    <InputGroupAddon>
                      <KeyRound />
                    </InputGroupAddon>
                    <InputGroupInput
                      id="mfa-setup-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="请输入当前密码"
                      required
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
                    确认密码可防止仅凭已登录会话绑定新的认证器。
                  </FieldDescription>
                </Field>
              </FieldGroup>

              {setupError ? <FieldError>{setupError}</FieldError> : null}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleSetupOpenChange(false)}
                  disabled={setupBusy}
                >
                  取消
                </Button>
                <Button type="submit" disabled={setupBusy}>
                  {setupBusy ? <Spinner data-icon /> : null}
                  生成二维码
                </Button>
              </DialogFooter>
            </form>
          ) : null}

          {stage === "verify" && setup ? (
            <form onSubmit={confirmSetup} className="flex flex-col gap-5">
              <div className="flex flex-col items-center gap-3">
                <div className="w-fit rounded-lg bg-white p-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={setup.qrDataUrl}
                    alt="两步验证二维码"
                    className="size-48"
                  />
                </div>
                <div className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2">
                  <code className="min-w-0 break-all font-mono text-xs">
                    {setup.secret}
                  </code>
                  <CopyButton value={setup.secret} label="复制密钥" />
                </div>
                <p className="text-xs text-muted-foreground">
                  无法扫码时，在认证器应用中手动输入该密钥。
                </p>
              </div>

              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="mfa-setup-code">
                    6 位验证码
                  </FieldLabel>
                  <Input
                    id="mfa-setup-code"
                    className="font-mono tracking-widest"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="123456"
                    maxLength={6}
                    required
                  />
                </Field>
              </FieldGroup>

              {setupError ? <FieldError>{setupError}</FieldError> : null}

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => handleSetupOpenChange(false)}
                  disabled={setupBusy}
                >
                  稍后完成
                </Button>
                <Button type="submit" disabled={setupBusy}>
                  {setupBusy ? <Spinner data-icon /> : null}
                  验证并启用
                </Button>
              </DialogFooter>
            </form>
          ) : null}

          {stage === "recovery" && recoveryCodes ? (
            <div className="flex flex-col gap-5">
              <Alert>
                <CheckCircle2 />
                <AlertTitle>两步验证已启用</AlertTitle>
                <AlertDescription>
                  请将恢复码保存到离线位置；每个恢复码只能使用一次。
                </AlertDescription>
              </Alert>

              <div className="grid grid-cols-2 gap-2 rounded-lg border p-3 font-mono text-sm">
                {recoveryCodes.map((item) => (
                  <span key={item} className="tracking-wide">
                    {item}
                  </span>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <CopyButton
                  value={recoveryCodes.join("\n")}
                  label="复制全部恢复码"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => downloadRecoveryCodes(username, recoveryCodes)}
                >
                  <Download data-icon />
                  下载
                </Button>
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  onClick={() => handleSetupOpenChange(false)}
                >
                  我已保存，完成
                </Button>
              </DialogFooter>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={disableOpen} onOpenChange={handleDisableOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>关闭两步验证</DialogTitle>
            <DialogDescription>
              需要当前密码和有效的验证码或恢复码。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={disableMfa} className="flex flex-col gap-5">
            {data?.lastAdmin ? (
              <Alert>
                <AlertTriangle />
                <AlertTitle>当前账号是唯一启用的管理员</AlertTitle>
                <AlertDescription>
                  关闭后仅凭密码即可登录控制台。请确保密码足够强，并尽快重新启用两步验证。
                </AlertDescription>
              </Alert>
            ) : null}

            <FieldGroup className="gap-4">
              <Field>
                <FieldLabel htmlFor="mfa-disable-password">当前密码</FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <KeyRound />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="mfa-disable-password"
                    type={showDisablePassword ? "text" : "password"}
                    autoComplete="current-password"
                    value={disablePassword}
                    onChange={(event) =>
                      setDisablePassword(event.target.value)
                    }
                    required
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      variant="ghost"
                      size="icon-sm"
                      onClick={() =>
                        setShowDisablePassword((value) => !value)
                      }
                      aria-label={
                        showDisablePassword ? "隐藏密码" : "显示密码"
                      }
                    >
                      {showDisablePassword ? <EyeOff /> : <Eye />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>

              <Field>
                <FieldLabel htmlFor="mfa-disable-code">
                  验证码或恢复码
                </FieldLabel>
                <Input
                  id="mfa-disable-code"
                  className="font-mono tracking-widest"
                  autoComplete="one-time-code"
                  value={disableCode}
                  onChange={(event) => setDisableCode(event.target.value)}
                  placeholder="123456"
                  required
                  maxLength={64}
                />
              </Field>
            </FieldGroup>

            {disableError ? <FieldError>{disableError}</FieldError> : null}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => handleDisableOpenChange(false)}
                disabled={disableBusy}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={disableBusy}
              >
                {disableBusy ? <Spinner data-icon /> : null}
                关闭两步验证
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
