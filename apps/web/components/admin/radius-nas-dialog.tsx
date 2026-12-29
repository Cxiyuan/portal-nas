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
import { apiFetch } from "@/lib/client/api";
import type { RadiusNas } from "@/lib/types";

const NAS_TYPES = [
  "other",
  "cisco",
  "juniper",
  "mikrotik",
  "windows",
  "pfsense",
  "opnsense",
];

interface RadiusNasDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nas: RadiusNas | null;
  onSaved: () => void;
}

export function RadiusNasDialog({
  open,
  onOpenChange,
  nas,
  onSaved,
}: RadiusNasDialogProps) {
  const editing = Boolean(nas);

  const [nasname, setNasname] = useState("");
  const [shortname, setShortname] = useState("");
  const [type, setType] = useState("other");
  const [ports, setPorts] = useState("");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [server, setServer] = useState("");
  const [community, setCommunity] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setNasname(nas?.nasname ?? "");
    setShortname(nas?.shortname ?? "");
    setType(nas?.type ?? "other");
    setPorts(nas?.ports !== null && nas?.ports !== undefined ? String(nas.ports) : "");
    setSecret("");
    setShowSecret(false);
    setServer(nas?.server ?? "");
    setCommunity(nas?.community ?? "");
    setDescription(nas?.description ?? "");
    setError(null);
  }, [open, nas]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedName = nasname.trim();
    if (!trimmedName) {
      setError("请输入 NAS 地址");
      return;
    }
    if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(trimmedName)) {
      setError("NAS 地址格式无效");
      return;
    }
    if (!editing && !secret) {
      setError("请输入共享密钥");
      return;
    }
    if (secret.length > 128 || /[\r\n\0]/.test(secret)) {
      setError("共享密钥无效");
      return;
    }

    let parsedPorts: number | null = null;
    if (ports.trim()) {
      const value = Number(ports);
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        setError("端口必须是 0-65535 的整数");
        return;
      }
      parsedPorts = value;
    }

    setSaving(true);
    try {
      if (editing && nas) {
        await apiFetch<{ ok: boolean }>(`/api/admin/radius-nas/${nas.id}`, {
          method: "PUT",
          body: JSON.stringify({
            nasname: trimmedName,
            shortname: shortname.trim(),
            type,
            ports: parsedPorts,
            secret: secret || undefined,
            server: server.trim(),
            community: community.trim(),
            description: description.trim(),
          }),
        });
        toast.success("NAS 客户端已更新", {
          description: "重启 FreeRADIUS 后生效。",
        });
      } else {
        await apiFetch<{ ok: boolean }>("/api/admin/radius-nas", {
          method: "POST",
          body: JSON.stringify({
            nasname: trimmedName,
            shortname: shortname.trim(),
            type,
            ports: parsedPorts,
            secret,
            server: server.trim(),
            community: community.trim(),
            description: description.trim(),
          }),
        });
        toast.success("NAS 客户端已创建", {
          description: "重启 FreeRADIUS 后生效。",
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
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        aria-describedby={undefined}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>
              {editing ? "编辑 NAS 客户端" : "新增 NAS 客户端"}
            </DialogTitle>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field data-disabled={saving}>
              <FieldLabel htmlFor="radius-nas-name">NAS 地址</FieldLabel>
              <Input
                id="radius-nas-name"
                value={nasname}
                onChange={(event) => setNasname(event.target.value)}
                placeholder="10.44.77.254"
                disabled={saving}
                autoComplete="off"
                required
              />
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-shortname">短名称</FieldLabel>
                <Input
                  id="radius-nas-shortname"
                  value={shortname}
                  onChange={(event) => setShortname(event.target.value)}
                  placeholder="opnsense"
                  disabled={saving}
                  autoComplete="off"
                />
              </Field>
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-type">类型</FieldLabel>
                <Select value={type} onValueChange={setType} disabled={saving}>
                  <SelectTrigger id="radius-nas-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {NAS_TYPES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {value}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-ports">端口</FieldLabel>
                <Input
                  id="radius-nas-ports"
                  type="number"
                  min={0}
                  max={65535}
                  step={1}
                  value={ports}
                  onChange={(event) => setPorts(event.target.value)}
                  placeholder="0-65535"
                  disabled={saving}
                />
              </Field>
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-secret">共享密钥</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="radius-nas-secret"
                    type={showSecret ? "text" : "password"}
                    value={secret}
                    onChange={(event) => setSecret(event.target.value)}
                    placeholder={editing ? "留空保持不变" : "共享密钥"}
                    disabled={saving}
                    autoComplete="new-password"
                    required={!editing}
                  />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      variant="ghost"
                      size="icon-sm"
                      disabled={saving}
                      onClick={() => setShowSecret((value) => !value)}
                      aria-label={showSecret ? "隐藏密钥" : "显示密钥"}
                    >
                      {showSecret ? <EyeOff /> : <Eye />}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-server">服务器</FieldLabel>
                <Input
                  id="radius-nas-server"
                  value={server}
                  onChange={(event) => setServer(event.target.value)}
                  disabled={saving}
                  autoComplete="off"
                />
              </Field>
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="radius-nas-community">Community</FieldLabel>
                <Input
                  id="radius-nas-community"
                  value={community}
                  onChange={(event) => setCommunity(event.target.value)}
                  disabled={saving}
                  autoComplete="off"
                />
              </Field>
            </div>

            <Field data-disabled={saving}>
              <FieldLabel htmlFor="radius-nas-description">描述</FieldLabel>
              <Input
                id="radius-nas-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={saving}
                autoComplete="off"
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
