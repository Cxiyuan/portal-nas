export interface RangeOption {
  value: string;
  label: string;
}

export const RANGE_OPTIONS: RangeOption[] = [
  { value: "1h", label: "最近 1 小时" },
  { value: "6h", label: "最近 6 小时" },
  { value: "24h", label: "最近 24 小时" },
  { value: "7d", label: "最近 7 天" },
  { value: "30d", label: "最近 30 天" },
];

export const SESSION_RANGE_OPTIONS: RangeOption[] = [
  { value: "all", label: "全部时间" },
  ...RANGE_OPTIONS,
];

export function rangeLabel(value: string): string {
  return (
    RANGE_OPTIONS.find((option) => option.value === value)?.label ??
    "自定义时间"
  );
}
