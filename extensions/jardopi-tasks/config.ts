/**
 * `.ordna/config.yaml` reader — all keys optional, defaults match upstream.
 * Only the `file` storage backend is supported (git-ref/hybrid out of scope).
 *
 * Adapted from ordna — https://github.com/FreHilm/ordna (MIT).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseYamlBlock, type YamlValue } from "./yaml.ts";

export interface OrdnaConfig {
  storage: string;
  tasksDir: string;
  statuses: string[];
  idPrefix: string;
  zeroPaddedIds: number;
}

export const DEFAULT_CONFIG: OrdnaConfig = {
  storage: "file",
  tasksDir: "tasks",
  statuses: ["todo", "doing", "done"],
  idPrefix: "T",
  zeroPaddedIds: 3,
};

/** Walk up from `startDir` to the nearest dir containing `.ordna/config.yaml`. */
export function findOrdnaRoot(startDir: string): string | undefined {
  let dir = resolve(startDir);
  for (;;) {
    if (existsSync(join(dir, ".ordna", "config.yaml"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function pickString(record: Record<string, YamlValue>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function pickNumber(record: Record<string, YamlValue>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" ? value : undefined;
}

function pickStringList(record: Record<string, YamlValue>, key: string): string[] | undefined {
  const value = record[key];
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => String(item));
}

export function readConfig(root: string): OrdnaConfig {
  const record = parseYamlBlock(readFileSync(join(root, ".ordna", "config.yaml"), "utf8"));
  const config: OrdnaConfig = {
    storage: pickString(record, "storage") ?? DEFAULT_CONFIG.storage,
    tasksDir: pickString(record, "tasksDir") ?? DEFAULT_CONFIG.tasksDir,
    statuses: pickStringList(record, "statuses") ?? DEFAULT_CONFIG.statuses,
    idPrefix: pickString(record, "idPrefix") ?? DEFAULT_CONFIG.idPrefix,
    zeroPaddedIds: pickNumber(record, "zeroPaddedIds") ?? DEFAULT_CONFIG.zeroPaddedIds,
  };
  if (config.storage !== "file") {
    throw new Error(`ordna storage "${config.storage}" not supported (file backend only)`);
  }
  return config;
}
