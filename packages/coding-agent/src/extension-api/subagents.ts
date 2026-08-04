/**
 * Subagents surface: the roster seed lifecycle (hash-sidecar edit protection),
 * the reviewer cross-vendor rule and spawn resolution, and def loading and
 * validation for the subagent roster.
 */

// ── seed lifecycle ──

/** Sidecar sentinel marking a roster file as hand-edited. */
export { SEED_EDITED } from "../core/subagent-roster-seed.ts";
/** Options for seedRoster: deterministic seams for tests. */
export type { SeedRosterOptions } from "../core/subagent-roster-seed.ts";
/** One renamed role's old bundled seed body, keyed by its old role id. */
export { RENAMED_ROLE_SEEDS } from "../core/subagent-roster-seed.ts";
/** Known prior bundled file-content hashes, proving an untouched old bundle. */
export { PRIOR_ROSTER_FILE_HASHES } from "../core/subagent-roster-seed.ts";
/** Seed bundled roster defs without following linked roster state. */
export { seedRoster } from "../core/subagent-roster-seed.ts";
/** Product-style entry point: seed the roster under an explicit agent dir. */
export { seedSubagentRoster } from "../core/subagent-roster-seed.ts";
/** Mark a roster file hand-edited under the same lock used by seeding. */
export { markRosterFileEdited } from "../core/subagent-roster-seed.ts";
/** Rewrite one roster file and anchor its edit while holding the seed lock. */
export { rewriteRosterFileEdited } from "../core/subagent-roster-seed.ts";

// ── reviewer rule and spawn resolution ──

/** Vendor family of a SyPi provider (openai-codex is still openai). */
export { vendorOf } from "../core/subagent-host-policy.ts";
/** Clamp + assert the reviewer invariants; throws on a same-vendor pick. */
export { enforceReviewerRule } from "../core/subagent-host-policy.ts";
/** The reviewer rule: cross-vendor always, never `max` effort. */
export { pickReviewer } from "../core/subagent-host-policy.ts";
/** With only a Claude sub authed, roster roles collapse to Claude models. */
export { CLAUDE_COLLAPSE } from "../core/subagent-host-policy.ts";
/** The final resort when a def's whole fallback chain is exhausted. */
export { openrouterBackstop } from "../core/subagent-host-policy.ts";
/** Options for resolveSpawnDef. */
export type { SubagentResolveSpawnOptions } from "../core/subagent-host-policy.ts";
/** Resolve a def's model at spawn time: aliases, reviewer rule, fallback walk. */
export { resolveSpawnDef } from "../core/subagent-host-policy.ts";
/** Resolve per-role overrides from the profile's `subagents` block. */
export { resolveRoleOverrides } from "../core/subagent-host-policy.ts";
/** Options for resolveRoleOverrides. */
export type { SubagentOverrideResolveOptions } from "../core/subagent-roster-preferences.ts";
/** Hard-tier roster roles — the work preset upgrades these to DeepSeek v4 Pro. */
export { SUBAGENT_HARD_ROLES } from "../core/subagent-roster-preferences.ts";

// ── def loading and validation ──

/** Parse one fallback reference: `provider/model[@effort]`, or a bare alias. */
export { parseSubagentFallbackRef } from "../core/subagent-roster-files.ts";
/** Typebox gate for one fallback step from outside. */
export { SubagentFallbackStepSchema } from "../core/subagent-roster-files.ts";
/** Validate one fallback step against its schema. */
export { validateSubagentFallbackStep } from "../core/subagent-roster-files.ts";
/** Typebox gate for anything def-shaped from outside. */
export { SubagentAgentDefSchema } from "../core/subagent-roster-files.ts";
/** Validate one agent def against its schema. */
export { validateSubagentAgentDef } from "../core/subagent-roster-files.ts";
/** Semantic lint of one agent def against the live tool + profile sets. */
export { lintSubagentDefinition } from "../core/subagent-roster-files.ts";
/** Read one user roster file. */
export { readSubagentRosterFile } from "../core/subagent-roster-files.ts";
/** Rewrite one user roster file only when its current contents can be read. */
export { rewriteSubagentRosterFile } from "../core/subagent-roster-files.ts";
/** Retired user-agent location, kept only so callers can assert it is unused. */
export { subagentUserAgentsDir } from "../core/subagent-roster-files.ts";

// ── core def types ──

/** Core subagent def, fallback, role, and effort types. */
export type {
  SubagentAgentDef,
  SubagentAgentDefDiagnostic,
  SubagentFallbackStep,
  SubagentEffortLevel,
  SubagentRoleId,
} from "../core/subagent-facade.ts";
