/** Persisted JSONL permission rules behind injectable state and file reads. */
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { Check } from "typebox/value";
import { extensionStateDir } from "./state-paths.ts";
import { PERMISSION_RULE_SCHEMA, type PermissionRule } from "./permission-rules.ts";

const NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

export interface ProfilePermissionDirectoryOptions {
  readonly agentDir: string;
  readonly profile: string;
}

/**
 * How far a filesystem timestamp may lag the write that set it. Kernels stamp
 * from a coarse clock (ext4 rounds to the tick; FAT to two seconds), so a
 * rewrite landing in the same granule as an earlier one is invisible in mtime
 * and ctime alike. A cache entry is only trustworthy once its read provably
 * happened after every write that could share the observed timestamp — until
 * then the ruleset is re-read, so authorization never runs on stale policy.
 */
const TIMESTAMP_GRANULE_MS = 2_000;

export class PermissionRulesetError extends Error {
  override readonly name = "PermissionRulesetError";
}

export interface PermissionRulesetStoreOptions {
  readonly directory?: () => string;
  readonly profile?: ProfilePermissionDirectoryOptions;
  readonly readText?: (path: string) => string;
  readonly mtimeMs?: (path: string) => number;
  readonly ctimeMs?: (path: string) => number;
  readonly appendText?: (path: string, text: string) => void;
  readonly listEntries?: (directory: string) => readonly string[];
  readonly writeText?: (path: string, text: string) => void;
}

function requireName(name: string): string {
  if (!NAME.test(name)) throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
  return name;
}

function requireProfileName(profile: string): string {
  if (!NAME.test(profile)) throw new Error(`invalid profile name ${JSON.stringify(profile)}`);
  return profile;
}

/**
 * Resolve one validated profile's permission directory without creating state.
 */
export function profilePermissionDirectory(options: ProfilePermissionDirectoryOptions): string {
  if (!isAbsolute(options.agentDir))
    throw new Error(
      `profile permission agent directory must be absolute: ${JSON.stringify(options.agentDir)}`,
    );
  return join(options.agentDir, "profiles", requireProfileName(options.profile), "permissions");
}

function ensurePermissionDirectory(path: string): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
}

function defaultDirectory(): string {
  return extensionStateDir("permissions");
}

function parse(path: string, raw: string): PermissionRule[] {
  const rules: PermissionRule[] = [];
  for (const [index, line] of raw.split("\n").entries()) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    let value: unknown;
    try {
      value = JSON.parse(trimmed);
    } catch {
      throw new PermissionRulesetError(
        `permission ruleset "${path}" line ${index + 1} is invalid: expected valid JSON - fix or remove the line`,
      );
    }
    if (!Check(PERMISSION_RULE_SCHEMA, value)) {
      throw new PermissionRulesetError(
        `permission ruleset "${path}" line ${index + 1} is invalid: expected a permission rule - fix or remove the line`,
      );
    }
    rules.push(value);
  }
  return rules;
}

/** Fail-closed reader. Missing ruleset means empty policy; every other read error rejects. */
export class PermissionRulesetStore {
  readonly #directory: () => string;
  readonly #readText: (path: string) => string;
  readonly #mtimeMs: (path: string) => number;
  readonly #ctimeMs: (path: string) => number;
  readonly #appendText: (path: string, text: string) => void;
  readonly #listEntries: (directory: string) => readonly string[];
  readonly #writeText: (path: string, text: string) => void;
  readonly #cache = new Map<
    string,
    {
      readonly mtimeMs: number;
      readonly ctimeMs: number;
      /** The read outran the timestamp's granule, so the stamps identify it. */
      readonly settled: boolean;
      readonly rules: PermissionRule[];
    }
  >();

  constructor(options: PermissionRulesetStoreOptions = {}) {
    if (options.directory !== undefined && options.profile !== undefined)
      throw new Error("permission ruleset directory and profile cannot both be configured");
    const profile = options.profile;
    this.#directory =
      options.directory ??
      (profile === undefined ? defaultDirectory : () => profilePermissionDirectory(profile));
    this.#readText = options.readText ?? ((path) => readFileSync(path, "utf8"));
    this.#mtimeMs = options.mtimeMs ?? ((path) => statSync(path).mtimeMs);
    // Collapsing the pair onto an injected mtime only reaches a caller that stubs the clock
    // but not the file; nothing in the product injects either, so the two stamps stay
    // independent wherever the staleness check actually runs.
    this.#ctimeMs = options.ctimeMs ?? options.mtimeMs ?? ((path) => statSync(path).ctimeMs);
    this.#appendText =
      options.appendText ??
      ((path, text) => {
        ensurePermissionDirectory(path);
        appendFileSync(path, text);
      });
    this.#listEntries = options.listEntries ?? ((directory) => readdirSync(directory));
    this.#writeText =
      options.writeText ??
      ((path, text) => {
        ensurePermissionDirectory(path);
        writeFileSync(path, text);
      });
  }

  path(name: string): string {
    return join(this.#directory(), `${requireName(name)}.jsonl`);
  }

  reset(): void {
    this.#cache.clear();
  }

  /** Append one validated rule and invalidate all cached policy reads. */
  append(name: string, rule: PermissionRule): void {
    if (!Check(PERMISSION_RULE_SCHEMA, rule))
      throw new PermissionRulesetError("permission rule is invalid");
    this.#appendText(this.path(name), `${JSON.stringify(rule)}\n`);
    this.reset();
  }

  /**
   * List valid ruleset file names without exposing malformed state entries.
   * A missing directory means no rulesets; any other read error rejects so an
   * unreadable registry never presents as an empty policy list.
   */
  list(): string[] {
    let entries: readonly string[];
    try {
      entries = this.#listEntries(this.#directory());
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return [];
      throw new PermissionRulesetError(
        `permission ruleset directory "${this.#directory()}" is unavailable: ${error instanceof Error ? error.message : "unreadable"} - restore access to the directory`,
      );
    }
    return entries
      .filter((entry) => entry.endsWith(".jsonl"))
      .map((entry) => entry.slice(0, -".jsonl".length))
      .filter((name) => NAME.test(name))
      .toSorted();
  }

  /** Replace one ruleset and invalidate cached authorization state. */
  write(name: string, rules: readonly PermissionRule[]): void {
    if (!rules.every((rule) => Check(PERMISSION_RULE_SCHEMA, rule)))
      throw new PermissionRulesetError("permission rule is invalid");
    const body = rules.map((rule) => JSON.stringify(rule)).join("\n");
    this.#writeText(this.path(name), rules.length === 0 ? "" : `${body}\n`);
    this.reset();
  }

  load(name: string): PermissionRule[] {
    const path = this.path(name);
    let mtimeMs: number;
    let ctimeMs: number;
    try {
      mtimeMs = this.#mtimeMs(path);
      ctimeMs = this.#ctimeMs(path);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")
        return [];
      throw new PermissionRulesetError(
        `permission ruleset "${path}" is unavailable: ${error instanceof Error ? error.message : "unreadable"} - restore or remove the ruleset`,
      );
    }
    const cached = this.#cache.get(path);
    if (cached?.settled === true && cached.mtimeMs === mtimeMs && cached.ctimeMs === ctimeMs) {
      return [...cached.rules];
    }
    // Taken before the read: a write this read misses cannot carry a timestamp
    // older than the moment the read began.
    const readAt = Date.now();
    let rules: PermissionRule[];
    try {
      rules = parse(path, this.#readText(path));
    } catch (error) {
      if (error instanceof PermissionRulesetError) throw error;
      throw new PermissionRulesetError(
        `permission ruleset "${path}" is unavailable: ${error instanceof Error ? error.message : "unreadable"} - restore or remove the ruleset`,
      );
    }
    const settled = readAt - Math.max(mtimeMs, ctimeMs) > TIMESTAMP_GRANULE_MS;
    this.#cache.set(path, { mtimeMs, ctimeMs, settled, rules });
    return [...rules];
  }
}
