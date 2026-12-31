"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { FormEvent } from "react";
import { AlertCircle, KeyRound, ShieldCheck } from "lucide-react";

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
  InputGroupInput,
} from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import { apiFetch } from "@/lib/client/api";
import type { LoginResponse } from "@/lib/types";

export function MfaForm({ username }: { username: string }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const { user } = await apiFetch<LoginResponse>("/api/auth/mfa/verify", {
        method: "POST",
        body: JSON.stringify({ code: code.trim() }),
      });
      router.replace(
        user.mustChangePassword ? "/change-password" : "/dashboard",
      );
      router.refresh();
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "验证失败",
      );
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-md">
        <CardHeader className="gap-2">
          <CardTitle className="flex items-center gap-2 text-2xl">
            <ShieldCheck className="size-6" />
            两步验证
          </CardTitle>
          <CardDescription>
            账号 <span className="font-medium">{username}</span>{" "}
            已启用动态验证码，请输入 6 位验证码或一次性恢复码。
          </CardDescription>
        </CardHeader>

        <CardContent className="flex flex-col gap-6">
          <form onSubmit={handleSubmit} className="flex flex-col gap-5">
            <FieldGroup className="gap-5">
              <Field>
                <FieldLabel htmlFor="mfa-code">
                  验证码或恢复码
                </FieldLabel>
                <InputGroup>
                  <InputGroupAddon>
                    <KeyRound />
                  </InputGroupAddon>
                  <InputGroupInput
                    id="mfa-code"
                    name="code"
                    className="font-mono tracking-widest"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    placeholder="123456"
                    autoComplete="one-time-code"
                    autoFocus
                    required
                    maxLength={64}
                  />
                </InputGroup>
                <FieldDescription>
                  验证码每 30 秒更新；恢复码使用后立即失效。登录凭证 5
                  分钟内有效。
                </FieldDescription>
              </Field>
            </FieldGroup>

            {error ? (
              <Alert variant="destructive">
                <AlertCircle />
                <AlertTitle>验证失败</AlertTitle>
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
              {loading ? "正在验证..." : "验证并登录"}
            </Button>
          </form>

          <Button variant="ghost" className="w-full" asChild>
            <Link href="/login">返回登录</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
