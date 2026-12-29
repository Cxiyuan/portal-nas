import { formatDateTime } from "./format";

function escapeCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);

  // Mitigate CSV formula injection when the file is opened in Excel.
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }

  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
): string {
  const lines = [headers.map(escapeCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function csvFilename(prefix: string): string {
  const stamp = formatDateTime(new Date().toISOString())
    .replace(/[-: ]/g, "")
    .slice(0, 12);
  return `${prefix}-${stamp}.csv`;
}
