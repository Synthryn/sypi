import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Behaviour", group: "Storage", label });

const gcBlobs = boolSetting({
  id: "gc.blobs",
  default: true,
  description:
    "`sypi --gc` removes stored original outputs that are past their retention. Pinned originals and those of unfinished work are kept; history and receipts stay.",
  ui: ui("Remove old stored files"),
});
const gcArchive = boolSetting({
  id: "gc.archive",
  default: true,
  description:
    "`sypi --gc` archives sessions untouched for the cold-archive days. Nothing is deleted: archived sessions stay in the library, and pinned sessions are never archived.",
  ui: ui("Archive old sessions"),
});
const gcColdDays = intSetting({
  id: "gc.coldArchiveAfterDays",
  default: 30,
  min: 1,
  max: 36500,
  description: "Days without a message after which `sypi --gc` archives a session.",
  ui: ui("Archive after (days)"),
});
const gcRetentionDays = intSetting({
  id: "gc.retentionDays",
  default: 0,
  min: 0,
  max: 36500,
  description:
    "Days `sypi --gc` keeps a stored original. 0 uses the retention saved from the original output view (7 days until changed there).",
  ui: ui("Original retention (days)"),
});

const packFiles = boolSetting({
  id: "sessions.pack.includeFiles",
  default: true,
  description:
    "A session pack also holds the files the session read or edited, as they are now. Credential files are never packed, whatever this says.",
  ui: ui("Pack referenced files"),
});
const packMegabytes = intSetting({
  id: "sessions.pack.maxMegabytes",
  default: 50,
  min: 1,
  max: 4096,
  description:
    "Largest session pack, in megabytes, that is written or opened. Files that would not fit are left out of a pack.",
  ui: ui("Largest pack (MB)"),
});

export const STORAGE_SETTINGS = [
  gcBlobs,
  gcArchive,
  gcColdDays,
  gcRetentionDays,
  packFiles,
  packMegabytes,
];

export interface PackConfig {
  readonly includeFiles: boolean;
  readonly maxBytes: number;
}

export function packConfig(get: <T>(definition: SettingDefinition<T>) => T): PackConfig {
  return { includeFiles: get(packFiles), maxBytes: get(packMegabytes) * 1024 * 1024 };
}

export const storageDefinitions = {
  blobs: gcBlobs,
  archive: gcArchive,
  coldDays: gcColdDays,
  retentionDays: gcRetentionDays,
};

export interface StorageConfig {
  readonly blobs: boolean;
  readonly archive: boolean;
  readonly coldArchiveAfterDays: number;
  readonly retentionDays: number;
}

export function storageConfig(get: <T>(definition: SettingDefinition<T>) => T): StorageConfig {
  return {
    blobs: get(gcBlobs),
    archive: get(gcArchive),
    coldArchiveAfterDays: get(gcColdDays),
    retentionDays: get(gcRetentionDays),
  };
}
