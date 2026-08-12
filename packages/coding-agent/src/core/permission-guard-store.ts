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

  /** Missing or malformed config preserves all built-in guards. */
  load(ruleset: string): GuardConfig {
    try {
      const parsed: unknown = JSON.parse(this.#readText(this.path(ruleset)));
      return isGuardConfig(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
}
