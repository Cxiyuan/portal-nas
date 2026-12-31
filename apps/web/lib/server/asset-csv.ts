import {
  ASSET_CSV_MAX_ROWS,
  ASSET_DEVICE_TYPES,
  type AssetDeviceType,
} from "../asset-meta";
import { normalizeMac } from "../mac";

export interface AssetCsvRow {
  line: number;
  mac: string;
  assetId: string;
  owner: string | null;
  department: string | null;
  deviceType: AssetDeviceType;
  description: string | null;
}

export interface AssetCsvError {
  line: number;
  message: string;
}

export interface AssetCsvParseResult {
  /** Valid data rows; empty whenever `errors` is non-empty. */
  rows: AssetCsvRow[];
  errors: AssetCsvError[];
  /** Number of non-empty data rows found in the file. */
  totalRows: number;
}

interface CsvRecord {
  /** 1-based physical line where the record starts. */
  line: number;
  cells: string[];
}

const REQUIRED_HEADERS = ["mac", "asset_id"] as const;

/**
 * Small RFC 4180-style parser: quoted cells, doubled quotes and newlines
 * inside quotes. Returns physical line numbers for error reporting.
 */
function parseRecords(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;

  const pushField = () => {
    cells.push(field);
    field = "";
  };
  const pushRecord = () => {
    pushField();
    records.push({ line: recordLine, cells });
    cells = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
        continue;
      }
      if (char === "\n") line += 1;
      field += char;
      continue;
    }

    if (char === '"' && field === "") {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      pushField();
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      pushRecord();
      line += 1;
      recordLine = line;
      continue;
    }
    field += char;
  }

  if (field !== "" || cells.length > 0) {
    pushRecord();
  }
  return records;
}

export function parseAssetCsv(text: string): AssetCsvParseResult {
  const content = text.replace(/^\uFEFF/, "");
  if (!content.trim()) {
    return {
      rows: [],
      errors: [{ line: 0, message: "CSV 文件为空" }],
      totalRows: 0,
    };
  }

  const records = parseRecords(content);
  const headerRecord = records[0];
  if (!headerRecord) {
    return {
      rows: [],
      errors: [{ line: 0, message: "CSV 文件为空" }],
      totalRows: 0,
    };
  }

  const header = headerRecord.cells.map((cell) => cell.trim().toLowerCase());
  const columns = new Map<string, number>();
  for (let index = 0; index < header.length; index += 1) {
    const name = header[index];
    if (name && !columns.has(name)) columns.set(name, index);
  }

  const missing = REQUIRED_HEADERS.filter((name) => !columns.has(name));
  if (missing.length > 0) {
    return {
      rows: [],
      errors: [
        {
          line: headerRecord.line,
          message: `CSV 表头缺少 ${missing.join("、")} 列`,
        },
      ],
      totalRows: 0,
    };
  }

  const dataRecords = records
    .slice(1)
    .filter((record) => record.cells.some((cell) => cell.trim() !== ""));

  if (dataRecords.length === 0) {
    return {
      rows: [],
      errors: [{ line: 0, message: "CSV 没有数据行" }],
      totalRows: 0,
    };
  }
  if (dataRecords.length > ASSET_CSV_MAX_ROWS) {
    return {
      rows: [],
      errors: [
        {
          line: 0,
          message: `CSV 数据行不能超过 ${ASSET_CSV_MAX_ROWS} 行`,
        },
      ],
      totalRows: dataRecords.length,
    };
  }

  const cell = (record: CsvRecord, name: string): string => {
    const column = columns.get(name);
    if (column === undefined) return "";
    return (record.cells[column] ?? "").trim();
  };

  const rows: AssetCsvRow[] = [];
  const errors: AssetCsvError[] = [];
  const seen = new Map<string, number>();

  for (const record of dataRecords) {
    if (record.cells.length > header.length) {
      errors.push({
        line: record.line,
        message: "列数多于表头，请检查未加引号的逗号",
      });
      continue;
    }

    const rawMac = cell(record, "mac");
    if (!rawMac) {
      errors.push({ line: record.line, message: "MAC 地址不能为空" });
      continue;
    }
    const mac = normalizeMac(rawMac);
    if (!mac) {
      errors.push({
        line: record.line,
        message: `MAC 地址格式无效：${rawMac}`,
      });
      continue;
    }
    const firstLine = seen.get(mac);
    if (firstLine !== undefined) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 与第 ${firstLine} 行重复`,
      });
      continue;
    }
    seen.set(mac, record.line);

    const assetId = cell(record, "asset_id");
    if (!assetId) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的资产编号不能为空`,
      });
      continue;
    }
    if (assetId.length > 128) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的资产编号超过 128 个字符`,
      });
      continue;
    }

    const owner = cell(record, "owner");
    if (owner.length > 128) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的负责人超过 128 个字符`,
      });
      continue;
    }

    const department = cell(record, "department");
    if (department.length > 128) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的部门超过 128 个字符`,
      });
      continue;
    }

    const description = cell(record, "description");
    if (description.length > 255) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的描述超过 255 个字符`,
      });
      continue;
    }

    const rawDeviceType = cell(record, "device_type").toLowerCase();
    if (
      rawDeviceType &&
      !ASSET_DEVICE_TYPES.includes(rawDeviceType as AssetDeviceType)
    ) {
      errors.push({
        line: record.line,
        message: `MAC ${mac} 的设备类型必须是 printer 或 other`,
      });
      continue;
    }

    rows.push({
      line: record.line,
      mac,
      assetId,
      owner: owner || null,
      department: department || null,
      deviceType: (rawDeviceType || "other") as AssetDeviceType,
      description: description || null,
    });
  }

  return { rows, errors, totalRows: dataRecords.length };
}
