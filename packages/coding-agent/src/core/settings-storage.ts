/**
 * Settings storage backends: process-safe read-modify-write for settings.json,
 * plus an in-memory backend for tests.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { CONFIG_DIR_NAME } from "../config.ts";
import { resolvePath } from "../utils/paths.ts";
import { migrateSettings } from "./settings-migrations.ts";
import type { Settings } from "./settings-types.ts";

export type SettingsScope = "global" | "project";

export interface SettingsStorage {
  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void;
}

/** Read the raw JSON string of one settings scope, when the project is trusted. */
function readStorageSnapshot(
  storage: SettingsStorage,
  scope: SettingsScope,
  projectTrusted = true,
): string | undefined {
  if (scope === "project" && !projectTrusted) {
    return undefined;
  }

  let content: string | undefined;
  storage.withLock(scope, (current) => {
    content = current;
    return undefined;
  });

  return content;
}

/** Load one settings scope, migrating legacy shapes; errors degrade to {}. */
export function tryLoadFromStorage(
  storage: SettingsStorage,
  scope: SettingsScope,
  projectTrusted = true,
): { settings: Settings; error: Error | null; snapshot: string | undefined } {
  let snapshot: string | undefined;
  try {
    snapshot = readStorageSnapshot(storage, scope, projectTrusted);
    return {
      settings: snapshot ? migrateSettings(JSON.parse(snapshot) as Record<string, unknown>) : {},
      error: null,
      snapshot,
    };
  } catch (error) {
    return { settings: {}, error: error as Error, snapshot };
  }
}

// A shared buffer backs a synchronous, dependency-free sleep between lock tries.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

export class FileSettingsStorage implements SettingsStorage {
  private globalSettingsPath: string;
  private projectSettingsPath: string;

  constructor(cwd: string, agentDir: string) {
    const resolvedCwd = resolvePath(cwd);
    const resolvedAgentDir = resolvePath(agentDir);
    this.globalSettingsPath = join(resolvedAgentDir, "settings.json");
    this.projectSettingsPath = join(resolvedCwd, CONFIG_DIR_NAME, "settings.json");
  }

  private acquireLockSyncWithRetry(path: string): () => void {
    const maxAttempts = 10;
    const delayMs = 20;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return lockfile.lockSync(path, { realpath: false });
      } catch (error) {
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? String((error as { code?: unknown }).code)
            : undefined;
        if (code !== "ELOCKED" || attempt === maxAttempts) {
          throw error;
        }
        lastError = error;
        sleepSync(delayMs);
      }
    }

    throw (lastError as Error) ?? new Error("Failed to acquire settings lock");
  }

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const path = scope === "global" ? this.globalSettingsPath : this.projectSettingsPath;
    const dir = dirname(path);

    let release: (() => void) | undefined;
    try {
      // Only create directory and lock if file exists or we need to write
      const fileExists = existsSync(path);
      if (fileExists) {
        release = this.acquireLockSyncWithRetry(path);
      }
      const current = fileExists ? readFileSync(path, "utf-8") : undefined;
      let next = fn(current);
      if (next !== undefined) {
        // Only create directory when we actually need to write
        if (!existsSync(dir)) {
          mkdirSync(dir, { recursive: true });
        }
        if (!release) {
          release = this.acquireLockSyncWithRetry(path);
          // Another process may have created the file between the existence
          // check above and taking this lock: recompute against its real
          // contents so this write cannot clobber that one.
          const raced = existsSync(path) ? readFileSync(path, "utf-8") : undefined;
          if (raced !== current) {
            next = fn(raced);
          }
        }
        if (next !== undefined) {
          writeFileSync(path, next, "utf-8");
        }
      }
    } finally {
      if (release) {
        release();
      }
    }
  }
}

export class InMemorySettingsStorage implements SettingsStorage {
  private global: string | undefined;
  private project: string | undefined;

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const current = scope === "global" ? this.global : this.project;
    const next = fn(current);
    if (next !== undefined) {
      if (scope === "global") {
        this.global = next;
      } else {
        this.project = next;
      }
    }
  }
}
