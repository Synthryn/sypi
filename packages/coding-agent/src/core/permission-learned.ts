/**
 * Learned permission denials are a deny-only safety registry. Corrupt state
 * fails closed; only an explicit reset may replace it.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { getAgentDir } from "../config.ts";
import { type PermissionQuery, type PermissionRule } from "./permission-rules.ts";
import {
  profilePermissionDirectory,
  type ProfilePermissionDirectoryOptions,
} from "./permission-ruleset-store.ts";

export const DENIAL_LEARN_THRESHOLD = 2;

export interface LearnedStore {
  denies: PermissionRule[];
  counts: Record<string, number>;
}

/**
 * Profile-aware learned-deny storage. The string form keeps existing callers
 * on their legacy `<agentDir>/permissions` location until they opt in.
 */
export interface LearnedStoreOptions {
  readonly agentDir?: string;
  readonly directory?: () => string;
  readonly profile?: ProfilePermissionDirectoryOptions;
}

export type LearnedStoreLocation = string | LearnedStoreOptions | undefined;

const RULESET_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

const RULE_SCHEMA = Type.Object({
  action: Type.Union([Type.Literal("allow"), Type.Literal("deny"), Type.Literal("ask")]),
  tool: Type.Optional(Type.String()),
  command: Type.Optional(Type.String()),
  path: Type.Optional(Type.String()),
});

const STORE_SCHEMA = Type.Object({
  denies: Type.Array(RULE_SCHEMA),
  counts: Type.Record(Type.String(), Type.Integer({ minimum: 0 })),
});

export type LearnedStoreFailure = "invalid" | "unreadable";

export class LearnedStoreError extends Error {
  override readonly name = "LearnedStoreError";
  readonly kind: LearnedStoreFailure;
  readonly ruleset: string;
  readonly path: string;

  constructor(kind: LearnedStoreFailure, ruleset: string, path: string, detail: string) {
    super(`learned deny store for ruleset "${ruleset}" is ${kind}: ${detail}`);
    this.kind = kind;
    this.ruleset = ruleset;
    this.path = path;
  }
}

function requireRulesetName(ruleset: string): string {
  if (!RULESET_NAME_PATTERN.test(ruleset)) {
    throw new Error(`invalid permission ruleset name ${JSON.stringify(ruleset)}`);
  }
  return ruleset;
}

function learnedDirectory(location: LearnedStoreLocation): string {
  if (typeof location === "string") return join(location, "permissions");
  if (location?.directory !== undefined && location.profile !== undefined)
    throw new Error("learned permission directory and profile cannot both be configured");
  if (location?.directory !== undefined) return location.directory();
  if (location?.profile !== undefined) return profilePermissionDirectory(location.profile);
  return join(location?.agentDir ?? getAgentDir(), "permissions");
}

/** State file for one ruleset. `agentDir` remains supported for existing callers. */
export function learnedStorePath(ruleset: string, location?: LearnedStoreLocation): string {
  const directory = learnedDirectory(location);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return join(directory, `${requireRulesetName(ruleset)}.learned.json`);
}

function emptyStore(): LearnedStore {
  return { denies: [], counts: {} };
}

export function loadLearnedStore(ruleset: string, location?: LearnedStoreLocation): LearnedStore {
  const path = learnedStorePath(ruleset, location);
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
      return emptyStore();
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new LearnedStoreError("unreadable", ruleset, path, detail);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new LearnedStoreError("invalid", ruleset, path, detail);
  }
  if (!Check(STORE_SCHEMA, parsed)) {
    throw new LearnedStoreError(
      "invalid",
      ruleset,
      path,
      "expected deny rules and non-negative counts",
    );
  }
  return { denies: [...parsed.denies], counts: { ...parsed.counts } };
}

export function loadLearnedDenies(
  ruleset: string,
  location?: LearnedStoreLocation,
): PermissionRule[] {
  return loadLearnedStore(ruleset, location).denies.filter((rule) => rule.action === "deny");
}

function saveLearnedStore(
  ruleset: string,
  store: LearnedStore,
  location?: LearnedStoreLocation,
): void {
  writeFileSync(learnedStorePath(ruleset, location), `${JSON.stringify(store, null, 2)}\n`);
}

export function learnedRuleFor(query: PermissionQuery): PermissionRule {
  const rule: PermissionRule = { action: "deny", tool: query.tool };
  if (query.command !== undefined) rule.command = query.command;
  else if (query.path !== undefined) rule.path = query.path;
  return rule;
}

export function recordDenial(
  ruleset: string,
  query: PermissionQuery,
  location?: LearnedStoreLocation,
): { learned: boolean; rule: PermissionRule } {
  const store = loadLearnedStore(ruleset, location);
  const rule = learnedRuleFor(query);
  const signature = JSON.stringify(rule);
  if (store.denies.some((existing) => JSON.stringify(existing) === signature))
    return { learned: false, rule };
  const next = (store.counts[signature] ?? 0) + 1;
  if (next >= DENIAL_LEARN_THRESHOLD) {
    Reflect.deleteProperty(store.counts, signature);
    store.denies.push(rule);
    saveLearnedStore(ruleset, store, location);
    return { learned: true, rule };
  }
  store.counts[signature] = next;
  saveLearnedStore(ruleset, store, location);
  return { learned: false, rule };
}

/** Explicit recovery is only path allowed to replace malformed learned state. */
export function clearLearned(ruleset: string, location?: LearnedStoreLocation): number {
  let store: LearnedStore;
  try {
    store = loadLearnedStore(ruleset, location);
  } catch (error) {
    if (!(error instanceof LearnedStoreError)) throw error;
    saveLearnedStore(ruleset, emptyStore(), location);
    return 0;
  }
  const removed = store.denies.length;
  if (removed > 0 || Object.keys(store.counts).length > 0)
    saveLearnedStore(ruleset, emptyStore(), location);
  return removed;
}
