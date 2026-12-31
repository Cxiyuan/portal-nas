export const ASSET_DEVICE_TYPES = ["printer", "other"] as const;

export type AssetDeviceType = (typeof ASSET_DEVICE_TYPES)[number];

export const ASSET_DEVICE_TYPE_LABELS: Record<AssetDeviceType, string> = {
  printer: "打印机",
  other: "其他",
};

/** Header used by the asset CSV export/import format. */
export const ASSET_CSV_HEADERS = [
  "mac",
  "asset_id",
  "owner",
  "department",
  "device_type",
  "description",
] as const;

export const ASSET_CSV_MAX_ROWS = 2000;
export const ASSET_CSV_MAX_BYTES = 1024 * 1024;

export const ASSET_MAC_FORMAT_HINT = "aa:bb:cc:dd:ee:ff";
