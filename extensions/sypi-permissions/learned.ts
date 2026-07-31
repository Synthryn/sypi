/**
 * sypi-permissions/learned — denial-learns-rule store.
 *
 * When a human denies the same action twice, per-prompt confirmation for it
 * is pure friction — the second identical denial compiles into a *learned
 * deny*, a standing rule consulted ABOVE the ruleset and the approval
 * fast-path, so that action stops being asked.
 *
 * SECURITY — fail-safe by construction. Deny-only: `loadLearnedDenies`
 * filters to `action:"deny"`, so even a hand-tampered file can never
 * introduce an allow. A learned rule only ever makes a decision MORE
 * restrictive; it is a floor, never a fast-path. State lives next to the
 * ruleset files, keyed by ruleset name, in a `.json` (not `.jsonl`) file so
 * it never shows up as a switchable ruleset.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { rulesetPath, type PermissionQuery, type PermissionRule } from "../../core/perm-client.ts";

/** Identical denials needed before a learned deny is compiled. */
export const DENIAL_LEARN_THRESHOLD = 2;

/** On-disk shape: the compiled deny rules plus the pending per-signature tally. */
export interface LearnedStore {
  /** Compiled standing deny rules (consulted as a floor). */
  denies: PermissionRule[];
  /** Per-rule-signature denial tally not yet at the threshold. */
  counts: Record<string, number>;
}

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

/** A learned-deny registry failure must reject the call, never erase its floor. */
export class LearnedStoreError extends Error {
  override readonly name = "LearnedStoreError";

  constructor(
    readonly kind: LearnedStoreFailure,
    readonly ruleset: string,
    readonly path: string,
    detail: string,
  ) {
    super(`learned deny store for ruleset "${ruleset}" is ${kind}: ${detail}`);
  }
}

/** Learned-deny store file for a ruleset: `sypi/permissions/<ruleset>.learned.json`. */
export function learnedStorePath(ruleset: string): string {
  // rulesetPath validates the name before it is interpolated into this sibling
  // filename, so learned-state reads and writes cannot escape permissions state.
  return join(dirname(rulesetPath(ruleset)), `${ruleset}.learned.json`);
}

function emptyStore(): LearnedStore {
  return { denies: [], counts: {} };
}

/** Read learned denies; missing is empty, but corrupt or unreadable state fails closed. */
export function loadLearnedStore(ruleset: string): LearnedStore {
  const path = learnedStorePath(ruleset);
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

/** The standing learned deny rules for a ruleset (deny-only, fail-safe). */
export function loadLearnedDenies(ruleset: string): PermissionRule[] {
  return loadLearnedStore(ruleset).denies.filter((rule) => rule.action === "deny");
}

function saveLearnedStore(ruleset: string, store: LearnedStore): void {
  writeFileSync(learnedStorePath(ruleset), `${JSON.stringify(store, null, 2)}\n`);
}

/**
 * Targeted at the exact action, not broadened to the whole tool: an implicit
 * learn should only silence what the user actually kept denying.
 */
export function learnedRuleFor(query: PermissionQuery): PermissionRule {
  const rule: PermissionRule = { action: "deny", tool: query.tool };
  if (query.command !== undefined) rule.command = query.command;
  else if (query.path !== undefined) rule.path = query.path;
  return rule;
}

/**
 * Record one human denial of `query`. Returns `{ learned: true }` on the denial
 * that reaches the threshold — at which point the compiled rule is persisted to
 * `denies` and its pending tally cleared. An already-learned action is a no-op.
 */
export function recordDenial(
  ruleset: string,
  query: PermissionQuery,
): { learned: boolean; rule: PermissionRule } {
  const store = loadLearnedStore(ruleset);
  const rule = learnedRuleFor(query);
  const sig = JSON.stringify(rule);
  if (store.denies.some((existing) => JSON.stringify(existing) === sig)) {
    return { learned: false, rule };
  }
  const next = (store.counts[sig] ?? 0) + 1;
  if (next >= DENIAL_LEARN_THRESHOLD) {
    delete store.counts[sig];
    store.denies.push(rule);
    saveLearnedStore(ruleset, store);
    return { learned: true, rule };
  }
  store.counts[sig] = next;
  saveLearnedStore(ruleset, store);
  return { learned: false, rule };
}

/** Clear every learned deny + pending tally for a ruleset; returns how many
 *  standing denies were removed (the escape hatch for a wrongly-learned rule). */
export function clearLearned(ruleset: string): number {
  let store: LearnedStore;
  try {
    store = loadLearnedStore(ruleset);
  } catch (error) {
    if (!(error instanceof LearnedStoreError)) throw error;
    // An explicit user reset is the recovery path for corrupt learned state.
    saveLearnedStore(ruleset, emptyStore());
    return 0;
  }
  const removed = store.denies.length;
  if (removed > 0 || Object.keys(store.counts).length > 0) {
    saveLearnedStore(ruleset, emptyStore());
  }
  return removed;
}
