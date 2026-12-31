"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Upload } from "lucide-react";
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
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import {
  ASSET_CSV_HEADERS,
  ASSET_CSV_MAX_BYTES,
  ASSET_CSV_MAX_ROWS,
} from "@/lib/asset-meta";
import type { AssetImportResponse } from "@/lib/types";

interface AssetImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

async function postImport(csv: string): Promise<AssetImportResponse> {
  const response = await fetch("/api/admin/assets/import", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ csv }),
  });

  if (response.status === 401) {
    window.location.assign("/login");
    throw new Error("登录状态已过期");
  }

  const payload = (await response
    .json()
    .catch(() => null)) as
    | (AssetImportResponse & { error?: string; details?: string[] })
    | null;

  if (!response.ok) {
    // A 400 from the importer carries the per-line validation report.
    if (payload && Array.isArray(payload.errors)) {
      return payload;
    }
    const details =
      payload?.details && payload.details.length > 0
        ? `：${payload.details.join("；")}`
        : "";
    throw new Error(
      `${payload?.error ?? `请求失败（HTTP ${response.status}）`}${details}`,
    );
  }
  if (!payload) {
    throw new Error("导入响应无效");
  }
  return payload;
}

export function AssetImportDialog({
  open,
  onOpenChange,
  onImported,
}: AssetImportDialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const [report, setReport] = useState<AssetImportResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFile(null);
    setReport(null);
    setError(null);
    setImporting(false);
  }, [open]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setReport(null);

    if (!file) {
      setError("请选择 CSV 文件");
      return;
    }
    if (file.size > ASSET_CSV_MAX_BYTES) {
      setError("CSV 文件不能超过 1 MB");
      return;
    }

    setImporting(true);
    try {
      const csv = await file.text();
      const result = await postImport(csv);
      setReport(result);
      if (result.ok) {
        toast.success("资产导入完成", {
          description: `新增 ${result.created} 条，更新 ${result.updated} 条。`,
        });
        onImported();
        onOpenChange(false);
      }
    } catch (requestError) {
      setError(
        requestError instanceof Error ? requestError.message : "导入失败",
      );
    } finally {
      setImporting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!importing) onOpenChange(value);
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <DialogHeader>
            <DialogTitle>导入资产 CSV</DialogTitle>
            <DialogDescription>
              导入采用全量校验：任意一行失败则不会写入任何数据，并列出失败行。
            </DialogDescription>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <Field data-disabled={importing}>
              <FieldLabel htmlFor="asset-csv-file">CSV 文件</FieldLabel>
              <Input
                id="asset-csv-file"
                type="file"
                accept=".csv,text/csv"
                disabled={importing}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setReport(null);
                  setError(null);
                }}
              />
              <FieldDescription>
                表头：{ASSET_CSV_HEADERS.join(", ")}（mac、asset_id 必填，其余可选）。
                最多 {ASSET_CSV_MAX_ROWS} 行、1 MB；已存在的 MAC 会被更新。
              </FieldDescription>
            </Field>

            {report && !report.ok && report.errors.length > 0 ? (
              <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3">
                <p className="text-sm font-medium text-destructive">
                  {report.error ?? "CSV 校验失败，未导入任何数据"}
                </p>
                <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto text-xs text-muted-foreground">
                  {report.errors.map((issue, index) => (
                    <li key={`${issue.line}-${index}`}>
                      {issue.line > 0 ? `第 ${issue.line} 行：` : ""}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {error ? (
              <p role="alert" className="text-sm font-normal text-destructive">
                {error}
              </p>
            ) : null}
          </FieldGroup>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={importing}
            >
              取消
            </Button>
            <Button type="submit" disabled={importing || !file}>
              {importing ? <Spinner data-icon /> : <Upload data-icon />}
              导入
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
