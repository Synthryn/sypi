/** Persisted guard configuration behind injectable state/read seams. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isGuardConfig, type GuardConfig } from "./permission-command-guard.ts";
import {
  profilePermissionDirectory,
  type ProfilePermissionDirectoryOptions,
} from "./permission-ruleset-store.ts";
import { extensionStateDir } from "./state-paths.ts";

const NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

export interface PermissionGuardStoreOptions {
  readonly directory?: () => string;
  readonly profile?: ProfilePermissionDirectoryOptions;
  readonly readText?: (path: string) => string;
}

export class PermissionGuardConfigError extends Error {
  readonly code = "permission_guard_corrupt";
  readonly path: string;

  constructor(path: string, message: string, cause?: unknown) {
    super(`permission guard ${path}: ${message}`, cause === undefined ? undefined : { cause });
    this.name = "PermissionGuardConfigError";
    this.path = path;
  }
}

function requireName(name: string): string {
  if (!NAME.test(name)) throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
  return name;
}

export class PermissionGuardStore {
  readonly #directory: () => string;
  readonly #readText: (path: string) => string;

  constructor(options: PermissionGuardStoreOptions = {}) {
    if (options.directory !== undefined && options.profile !== undefined)
      throw new Error("permission guard directory and profile cannot both be configured");
    const profile = options.profile;
    this.#directory =
      options.directory ??
      (profile === undefined
        ? () => extensionStateDir("permissions")
        : () => profilePermissionDirectory(profile));
    this.#readText = options.readText ?? ((path) => readFileSync(path, "utf8"));
  }

  path(ruleset: string): string {
    return join(this.#directory(), `${requireName(ruleset)}.guard.json`);
  }

  /** An absent config is optional; unreadable or malformed policy is not. */
  load(ruleset: string): GuardConfig {
    const path = this.path(ruleset);
    let text: string;
    try {
      text = this.#readText(path);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return {};
      throw new PermissionGuardConfigError(path, "could not be read", error);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new PermissionGuardConfigError(path, "contains invalid JSON", error);
    }

    if (!isGuardConfig(parsed)) {
      throw new PermissionGuardConfigError(path, "does not match the guard schema");
    }
    return parsed;
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}
