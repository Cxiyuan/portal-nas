"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import {
  ASSET_DEVICE_TYPES,
  ASSET_DEVICE_TYPE_LABELS,
  ASSET_MAC_FORMAT_HINT,
  type AssetDeviceType,
} from "@/lib/asset-meta";
import { apiFetch } from "@/lib/client/api";
import { normalizeMac } from "@/lib/mac";
import type { Asset } from "@/lib/types";

interface AssetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  asset: Asset | null;
  onSaved: () => void;
}

export function AssetDialog({
  open,
  onOpenChange,
  asset,
  onSaved,
}: AssetDialogProps) {
  const editing = Boolean(asset);

  const [mac, setMac] = useState("");
  const [assetId, setAssetId] = useState("");
  const [owner, setOwner] = useState("");
  const [department, setDepartment] = useState("");
  const [deviceType, setDeviceType] = useState<AssetDeviceType>("other");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setMac(asset?.mac ?? "");
    setAssetId(asset?.assetId ?? "");
    setOwner(asset?.owner ?? "");
    setDepartment(asset?.department ?? "");
    setDeviceType(asset?.deviceType ?? "other");
    setDescription(asset?.description ?? "");
    setError(null);
  }, [open, asset]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const normalizedMac = normalizeMac(mac);
    if (!normalizedMac) {
      setError(
        `MAC 地址格式无效，应为 6 组十六进制（如 ${ASSET_MAC_FORMAT_HINT}）`,
      );
      return;
    }
    const trimmedAssetId = assetId.trim();
    if (!trimmedAssetId) {
      setError("请输入资产编号");
      return;
    }
    if (trimmedAssetId.length > 128) {
      setError("资产编号不能超过 128 个字符");
      return;
    }
    if (owner.trim().length > 128) {
      setError("负责人不能超过 128 个字符");
      return;
    }
    if (department.trim().length > 128) {
      setError("部门不能超过 128 个字符");
      return;
    }
    if (description.trim().length > 255) {
      setError("描述不能超过 255 个字符");
      return;
    }

    const payload = {
      assetId: trimmedAssetId,
      owner: owner.trim(),
      department: department.trim(),
      deviceType,
      description: description.trim(),
    };

    setSaving(true);
    try {
      if (editing && asset) {
        await apiFetch<{ ok: boolean }>(
          `/api/admin/assets/${encodeURIComponent(asset.mac)}`,
          {
            method: "PUT",
            body: JSON.stringify(payload),
          },
        );
        toast.success("资产已更新");
      } else {
        await apiFetch<{ ok: boolean }>("/api/admin/assets", {
          method: "POST",
          body: JSON.stringify({ mac: normalizedMac, ...payload }),
        });
        const printerHint =
          deviceType === "printer"
            ? "打印机 MAC 仍需加入 OPNsense Allowed MAC 才能零交互认证。"
            : undefined;
        toast.success("资产已创建", { description: printerHint });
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
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>{editing ? "编辑资产" : "新增资产"}</DialogTitle>
            <DialogDescription>
              MAC 保存时统一为小写冒号格式，采集器按该 MAC 关联设备会话。
            </DialogDescription>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field data-disabled={saving}>
              <FieldLabel htmlFor="asset-mac">MAC 地址</FieldLabel>
              <Input
                id="asset-mac"
                value={mac}
                onChange={(event) => setMac(event.target.value)}
                placeholder="AA-BB-CC-DD-EE-FF"
                disabled={saving || editing}
                autoComplete="off"
                className="font-mono"
                required
              />
              <FieldDescription>
                {editing
                  ? "MAC 是资产主键，编辑时不可修改；如需更正请删除后重新添加。"
                  : "支持冒号、短横线或无分隔输入，例如 AA-BB-CC-DD-EE-FF。"}
              </FieldDescription>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="asset-id">资产编号</FieldLabel>
                <Input
                  id="asset-id"
                  value={assetId}
                  onChange={(event) => setAssetId(event.target.value)}
                  placeholder="PRN-FLOOR2-01"
                  maxLength={128}
                  disabled={saving}
                  autoComplete="off"
                  required
                />
              </Field>
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="asset-type">类型</FieldLabel>
                <Select
                  value={deviceType}
                  onValueChange={(value) =>
                    setDeviceType(value as AssetDeviceType)
                  }
                  disabled={saving}
                >
                  <SelectTrigger id="asset-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {ASSET_DEVICE_TYPES.map((value) => (
                        <SelectItem key={value} value={value}>
                          {ASSET_DEVICE_TYPE_LABELS[value]}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="asset-owner">负责人</FieldLabel>
                <Input
                  id="asset-owner"
                  value={owner}
                  onChange={(event) => setOwner(event.target.value)}
                  maxLength={128}
                  disabled={saving}
                  autoComplete="off"
                />
              </Field>
              <Field data-disabled={saving}>
                <FieldLabel htmlFor="asset-department">部门</FieldLabel>
                <Input
                  id="asset-department"
                  value={department}
                  onChange={(event) => setDepartment(event.target.value)}
                  maxLength={128}
                  disabled={saving}
                  autoComplete="off"
                />
              </Field>
            </div>

            <Field data-disabled={saving}>
              <FieldLabel htmlFor="asset-description">描述</FieldLabel>
              <Textarea
                id="asset-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={255}
                rows={3}
                disabled={saving}
                placeholder="位置、型号或备注"
              />
            </Field>

            {deviceType === "printer" ? (
              <FieldDescription>
                标记为打印机后，仍需在 OPNsense Captive Portal 的 Allowed MAC
                addresses 中手动加入该 MAC，才能零交互认证。本页面不会自动同步
                OPNsense。
              </FieldDescription>
            ) : null}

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
