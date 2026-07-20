/**
 * jardopi-permissions/learned — denial-learns-rule store (T-243).
 *
 * When a human denies the same action twice, per-prompt confirmation for it is
 * pure friction: they clearly do not want it. The second identical denial
 * compiles into a *learned deny* — a standing rule the gate consults ABOVE the
 * ruleset and ABOVE the approval fast-path, so that action stops being asked
 * (and can never be re-prompted into an approve).
 *
 * SECURITY — fail-safe by construction. This store is DENY-ONLY:
 *   - `loadLearnedDenies` filters to `action:"deny"`, so even a hand-tampered
 *     file can never introduce an allow that some code path might honor.
 *   - A learned rule only ever makes a decision MORE restrictive; it is a floor,
 *     never a fast-path.
 * State lives in `~/.pi` (L3) next to the ruleset files, keyed by ruleset name,
 * in a `.json` (not `.jsonl`) file so it never shows up as a switchable ruleset.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { stateDir, type PermissionQuery, type PermissionRule } from "../../core/index.ts";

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
  counts: Type.Record(Type.String(), Type.Number()),
});

/** Learned-deny store file for a ruleset: `jardopi/permissions/<ruleset>.learned.json`. */
export function learnedStorePath(ruleset: string): string {
  return join(stateDir("permissions"), `${ruleset}.learned.json`);
}

function emptyStore(): LearnedStore {
  return { denies: [], counts: {} };
}

/** Read the learned-deny store; missing/malformed ⇒ empty (never throws). */
export function loadLearnedStore(ruleset: string): LearnedStore {
  try {
    const parsed: unknown = JSON.parse(readFileSync(learnedStorePath(ruleset), "utf8"));
    if (Check(STORE_SCHEMA, parsed)) {
      return { denies: [...parsed.denies], counts: { ...parsed.counts } };
    }
  } catch {
    // missing or corrupt store — treat as no learned denies
  }
  return emptyStore();
}

/** The standing learned deny rules for a ruleset (deny-only, fail-safe). */
export function loadLearnedDenies(ruleset: string): PermissionRule[] {
  return loadLearnedStore(ruleset).denies.filter((rule) => rule.action === "deny");
}

function saveLearnedStore(ruleset: string, store: LearnedStore): void {
  writeFileSync(learnedStorePath(ruleset), `${JSON.stringify(store, null, 2)}\n`);
}

/**
 * The deny rule a denial of `query` compiles to: targeted at the exact action
 * (command/path), not broadened to the whole tool — an implicit learn should
 * only silence what the user actually kept denying. Command globs are
 * prefix-tolerant (core's matcher), so a chained/flagged variant is still caught.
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
  const store = loadLearnedStore(ruleset);
  const removed = store.denies.length;
  if (removed > 0 || Object.keys(store.counts).length > 0) {
    saveLearnedStore(ruleset, emptyStore());
  }
  return removed;
}
