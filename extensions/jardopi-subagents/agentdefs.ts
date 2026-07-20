/**
 * jardopi-subagents/agentdefs — markdown agent definitions (F2).
 *
 * An agent def is a `.md` file: YAML frontmatter (`name, description, tools,
 * spawns, model, effort, fallback`) then a body that is the agent's system
 * prompt. Three sources are merged, later winning on name collision:
 *   1. `<ext>/agents/*.md`                              — the 14 built-in roster roles (bundled source of truth)
 *   2. `~/.pi/agent/jardopi/subagents/roster/*.md`       — user-global overrides (seeded from #1 on first run)
 *   3. `<cwd>/.pi/agents/*.md`                           — project overrides (trust-gated; see README)
 * Frontmatter is parsed by Pi's own `parseFrontmatter` (real YAML, the host's
 * dep — L7-clean, not a dep of ours). Every parsed def is gated through a
 * Typebox schema; a file whose YAML is malformed throws and is reported as a
 * diagnostic, never crashing the load.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { agentDir, DEFAULT_PROFILE, stateDir } from "../../core/index.ts";

/**
 * Pi's thinking-level union — the effort set. Derived directly from Pi's
 * `getThinkingLevel` return type, so it stays compile-checked against the host
 * (no parallel enum, no cross-extension import — L1).
 */
export type EffortLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

/** The effort levels (Pi's thinking-level set). */
export const EFFORT_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly EffortLevel[];

export function isEffortLevel(value: string): value is EffortLevel {
  return (EFFORT_LEVELS as readonly string[]).includes(value);
}

/**
 * One step of an ordered fallback chain (primary → next → …). `model` may be a
 * concrete provider model id or a user alias (Terra / Sol / Luna / Fable 5);
 * `provider` is absent only while the model is an unresolved alias — concrete
 * resolution happens at build time (roster.ts).
 */
export interface FallbackStep {
  model: string;
  /** Pi provider id (anthropic | openai-codex | xai | openrouter | …). */
  provider?: string;
  effort?: EffortLevel;
}

const EffortSchema = Type.Union(EFFORT_LEVELS.map((level) => Type.Literal(level)));

export const FallbackStepSchema = Type.Object({
  model: Type.String({ minLength: 1 }),
  provider: Type.Optional(Type.String({ minLength: 1 })),
  effort: Type.Optional(EffortSchema),
});

/**
 * A def's tool allowlist: a flat list (same tools on every profile) OR a
 * per-profile map keyed by profile name with a `base` default. The map
 * value for each profile is a FULL list (no additive syntax). Resolution at
 * spawn time (`resolveTools`): the active profile's key if present, else `base`,
 * else nothing (→ the read-only default is applied by `allowedToolsFor`).
 */
export type ToolsSpec = string[] | Record<string, string[]>;

const ToolsSpecSchema = Type.Union([
  Type.Array(Type.String()),
  Type.Record(Type.String(), Type.Array(Type.String())),
]);

export const AgentDefSchema = Type.Object({
  name: Type.String({ minLength: 1 }),
  description: Type.String(),
  tools: Type.Optional(ToolsSpecSchema),
  spawns: Type.Optional(Type.Array(Type.String())),
  delegate: Type.Optional(Type.Boolean()),
  model: Type.Optional(Type.String()),
  effort: Type.Optional(EffortSchema),
  fallback: Type.Optional(Type.Array(FallbackStepSchema)),
  prompt: Type.String(),
});

/**
 * Resolve a def's tool spec to a flat list for a given profile. A flat
 * list is profile-independent; a map picks the active profile's key, else
 * `base`, else undefined (a map with neither → caller applies the read-only
 * default). `profile` undefined (no active-profile context) resolves to `base`.
 */
export function resolveTools(tools: ToolsSpec | undefined, profile?: string): string[] | undefined {
  if (tools === undefined || Array.isArray(tools)) return tools;
  const byProfile = profile !== undefined ? tools[profile] : undefined;
  return byProfile ?? tools["base"];
}

/** Typebox gate for anything def-shaped from outside (files, stores). */
export function validateAgentDef(value: unknown): AgentDef | undefined {
  return Check(AgentDefSchema, value) ? value : undefined;
}

/** Typebox gate for one fallback step from outside. */
export function validateFallbackStep(value: unknown): FallbackStep | undefined {
  return Check(FallbackStepSchema, value) ? value : undefined;
}

export interface AgentDef {
  name: string;
  description: string;
  /** Tool allowlist — a flat list or a per-profile map; see `ToolsSpec`. */
  tools?: ToolsSpec;
  /**
   * Agent names this agent may delegate to via the `agent` tool — a pure
   * name-allowlist (the second constraint axis alongside `tools`), surfaced into
   * the child's prompt. Omit = no delegation guidance injected.
   */
  spawns?: string[];
  /**
   * Whether this agent may spawn subagents via the `agent` tool — the delegate
   * gate. The child's tool surface is its `tools:` allowlist, and
   * `agent` survives in that list only when this is true — absent/false strips
   * it, so a non-delegate subagent has no spawn/list/status surface at all;
   * `spawns` (above) then further restricts a delegate's targets. This is a
   * model-surface control (the child's tool set), not a security boundary.
   */
  delegate?: boolean;
  model?: string;
  /** Thinking effort for this agent (the effort level set). */
  effort?: EffortLevel;
  /** Ordered fallback chain, walked when the primary's provider isn't authed. */
  fallback?: FallbackStep[];
  /** The body of the file — the agent's system prompt. */
  prompt: string;
}

/**
 * Parse one fallback reference in compact string form:
 * `provider/model[@effort]` — or a bare alias like `Terra@medium` (no `/`),
 * whose provider is resolved at build time. OpenRouter models keep their inner
 * slash: `openrouter/deepseek/deepseek-v4-flash`.
 */
export function parseFallbackRef(raw: string): FallbackStep | undefined {
  let rest = raw.trim();
  if (rest === "") return undefined;
  let effort: EffortLevel | undefined;
  const at = rest.lastIndexOf("@");
  if (at > 0) {
    const suffix = rest.slice(at + 1).trim();
    if (isEffortLevel(suffix)) {
      effort = suffix;
      rest = rest.slice(0, at).trim();
    }
  }
  if (rest === "") return undefined;
  const slash = rest.indexOf("/");
  const step: FallbackStep =
    slash === -1
      ? { model: rest }
      : { provider: rest.slice(0, slash), model: rest.slice(slash + 1) };
  if (step.model === "" || step.provider === "") return undefined;
  if (effort !== undefined) step.effort = effort;
  return step;
}

/** A YAML scalar coerced to a non-empty string, else undefined. */
function asScalar(value: unknown): string | undefined {
  if (typeof value === "string") return value === "" ? undefined : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

/**
 * A YAML value normalised to a string list: a real sequence (`[a, b]` or a
 * block `- a` list) or a comma-separated scalar (`a, b`). Empty lists collapse
 * to undefined.
 */
function asList(value: unknown): string[] | undefined {
  let items: string[] | undefined;
  if (Array.isArray(value)) {
    items = value.map((item) => String(item).trim()).filter((item) => item.length > 0);
  } else if (typeof value === "string") {
    items = value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return items !== undefined && items.length > 0 ? items : undefined;
}

/**
 * A YAML `tools:` value normalised to a `ToolsSpec`: a scalar/list form
 * (`asList`) stays a flat list; a MAP (profile → list) becomes a
 * `Record<string, string[]>`, each value run through `asList` (so a profile's
 * tools may itself be a comma scalar or a YAML list). Empty forms collapse to
 * undefined (→ read-only default).
 */
function asToolsSpec(value: unknown): ToolsSpec | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const map: Record<string, string[]> = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
      const list = asList(raw);
      if (list !== undefined) map[key] = list;
    }
    return Object.keys(map).length > 0 ? map : undefined;
  }
  return asList(value);
}

/**
 * Parse one agent def from `.md` text via Pi's frontmatter parser; falls back
 * to `fallbackName` when frontmatter omits `name`. Throws only when the YAML
 * frontmatter is malformed (Pi's parser throws) — callers turn that into a
 * diagnostic. Otherwise the result is Typebox-gated (never trusted raw).
 */
export function parseAgentDef(text: string, fallbackName: string): AgentDef {
  const { frontmatter, body } = parseFrontmatter(text);
  const def: AgentDef = {
    name: asScalar(frontmatter["name"]) ?? fallbackName,
    description: asScalar(frontmatter["description"]) ?? "",
    prompt: body.trim(),
  };
  const tools = asToolsSpec(frontmatter["tools"]);
  if (tools !== undefined) def.tools = tools;
  const spawns = asList(frontmatter["spawns"]);
  if (spawns !== undefined) def.spawns = spawns;
  const delegate = frontmatter["delegate"];
  if (delegate === true || delegate === "true") def.delegate = true;
  // An EXPLICIT false is recorded (not dropped) so the roster overlay can tell
  // "file revokes delegate" from "file predates the flag" (loadAllDefs).
  else if (delegate === false || delegate === "false") def.delegate = false;
  const model = asScalar(frontmatter["model"]);
  if (model !== undefined) def.model = model;
  const effort = asScalar(frontmatter["effort"]);
  // Invalid effort / malformed fallback refs are dropped, not trusted (Typebox
  // gates the final shape below); valid fields survive.
  if (effort !== undefined && isEffortLevel(effort)) def.effort = effort;
  const fallbackRefs = asList(frontmatter["fallback"]);
  if (fallbackRefs !== undefined) {
    const steps = fallbackRefs
      .map(parseFallbackRef)
      .filter((step): step is FallbackStep => step !== undefined);
    if (steps.length > 0) def.fallback = steps;
  }
  return validateAgentDef(def) ?? { name: def.name, description: "", prompt: def.prompt };
}

/**
 * Serialize a `ToolsSpec` to frontmatter lines: a flat list becomes one
 * comma-scalar line (`tools: a, b`); a map becomes a `tools:` block with a
 * 2-space-indented `key: a, b` line per entry — the byte-style the roster ships.
 * An empty list drops the value (`tools:` / `  key:`) rather than a trailing
 * space.
 */
function toolsLine(key: string, list: readonly string[]): string {
  return list.length === 0 ? `${key}:` : `${key}: ${list.join(", ")}`;
}

function serializeToolsSpec(spec: ToolsSpec): string[] {
  if (Array.isArray(spec)) return [toolsLine("tools", spec)];
  const out = ["tools:"];
  for (const [key, list] of Object.entries(spec)) out.push(`  ${toolsLine(key, list)}`);
  return out;
}

/** Do two tool-name lists hold the same members (order-independent)? */
function sameNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((name) => set.has(name));
}

/**
 * Rewrite ONLY the `tools:` field of a roster `.md` file's frontmatter, leaving
 * every other frontmatter line and the body byte-for-byte. `profile` is
 * the active profile the edit is scoped to; `newTools` the full replacement list
 * for it. Shape rules (the `base` map key ↔ `DEFAULT_PROFILE`):
 *   - current spec is a MAP → set `map[key]` where `key` is `base` when editing
 *     under the default profile, else the profile name (created if new); every
 *     other key is preserved.
 *   - current spec is a flat list / scalar / absent:
 *       - editing under the default profile → stays a flat list (`tools: …`).
 *       - editing under a non-default profile → converts to a map
 *         `{ base: <original list>, <profile>: newTools }`, capturing the
 *         profile override without disturbing the base — UNLESS `newTools`
 *         holds the same names as the base, in which case it stays a flat list
 *         (no pointless map).
 * Returns the full new file text, or undefined when `text` has no parseable
 * leading `---` frontmatter block (caller then leaves the file untouched).
 */
export function rewriteToolsFrontmatter(
  text: string,
  profile: string,
  newTools: readonly string[],
): string | undefined {
  if (!text.startsWith("---\n")) return undefined;
  const close = text.indexOf("\n---", 4);
  if (close === -1) return undefined;
  let spec: ToolsSpec | undefined;
  try {
    spec = parseAgentDef(text, "x").tools;
  } catch {
    return undefined; // malformed YAML — never rewrite what we can't parse.
  }
  const fmLines = text.slice(4, close).split("\n");
  const afterClose = text.slice(close + 4); // everything past the closing "---"

  const editingBase = profile === DEFAULT_PROFILE;
  let nextSpec: ToolsSpec;
  if (spec !== undefined && !Array.isArray(spec)) {
    nextSpec = { ...spec, [editingBase ? "base" : profile]: [...newTools] };
  } else if (editingBase) {
    nextSpec = [...newTools];
  } else {
    // Flat list / absent, editing a non-default profile. Only FORK into a
    // per-profile map when the profile's tools actually differ from the base;
    // an identical set stays a flat list — never a pointless `{ base, <profile> }`
    // map whose two keys hold the same names.
    const baseList = Array.isArray(spec) ? spec : [];
    nextSpec = sameNames(baseList, newTools)
      ? [...baseList]
      : { base: [...baseList], [profile]: [...newTools] };
  }

  const serialized = serializeToolsSpec(nextSpec);
  const toolsIdx = fmLines.findIndex((line) => /^tools\s*:/.test(line));
  let nextFmLines: string[];
  if (toolsIdx === -1) {
    nextFmLines = [...fmLines, ...serialized];
  } else {
    // The field spans the `tools:` line plus any indented continuation lines
    // (a block map's `  base:` / `  work:`), stopping at the next top-level key.
    let end = toolsIdx + 1;
    while (end < fmLines.length && /^\s+\S/.test(fmLines[end] ?? "")) end++;
    nextFmLines = [...fmLines.slice(0, toolsIdx), ...serialized, ...fmLines.slice(end)];
  }
  return `---\n${nextFmLines.join("\n")}\n---${afterClose}`;
}

/**
 * Built-in `agents/` dir (the 14 roster roles, source of truth). Bundled inside
 * this extension's own subtree (`<ext>/agents/`) and resolved relative to this
 * file, so it points at the shipped roles whether jardopi runs from the repo or
 * is installed as a Pi package. Critically it is NOT `<ext>/../../agents`
 * — that would resolve to Pi's user agents dir (`~/.pi/agent/agents`) once
 * installed and collide with `userAgentsDir()` override files.
 */
export function repoAgentsDir(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "agents");
}

/**
 * Pi-native `~/.pi/agent/agents/` — the roster's OLD user override scope,
 * retired in favor of `rosterDir()` (the flagship L10 conformance case,
 * pain-point #2). Kept only so callers/tests can assert it is no longer part
 * of the roster's load path.
 */
export function userAgentsDir(): string {
  return join(agentDir(), "agents");
}

/**
 * User-global roster dir — `~/.pi/agent/jardopi/subagents/roster/` (respects
 * `PI_CODING_AGENT_DIR`). The jardopi-owned user override scope: seeded from
 * `repoAgentsDir()` on first run (`seedRoster()`) and never clobbered
 * thereafter, so a role or its system prompt is a plain file edit here — no
 * code change, no reinstall.
 */
export function rosterDir(): string {
  return join(stateDir("subagents"), "roster");
}

/** Project agent-def dir — `<cwd>/.pi/agents/` (project override scope). */
export function projectAgentsDir(cwd: string): string {
  return join(cwd, ".pi", "agents");
}

/**
 * One renamed role's old bundled seed body, keyed by its OLD role id — used by
 * `seedRoster()` (index.ts) to migrate an untouched old seed file to the
 * rename without clobbering a user's edit. Empty until a role is actually
 * renamed (framework only; no live renames exist yet — do not
 * fabricate entries).
 */
export const RENAMED_ROLE_SEEDS: Readonly<
  Record<string, { readonly to: string; readonly body: string }>
> = {};

/**
 * Known prior bundled FILE-content sha256 hashes per role id. When
 * a pre-existing install carries no seed-hash sidecar, a roster file whose
 * content hashes to one of these is provably an OLD bundled version the user
 * never edited — so `seedRoster()` may adopt the current bundle for it on the
 * first run, instead of the conservative record-baseline-and-defer path. Add an
 * entry ONLY when you change a bundled `agents/*.md` and want unedited pre-
 * sidecar installs to pick the change up immediately rather than one run later.
 */
export const PRIOR_ROSTER_FILE_HASHES: Readonly<Record<string, readonly string[]>> = {
  // general.md before it was broadened from a read-only discussion partner
  // into the everyday driver (broad toolset + generalist prompt), then before
  // the 2026-07 tool-surface refresh (fff/code_intel/codegraph/ast_edit/memory/
  // scratch/apply_patch + work-profile swagger/netpeek).
  general: [
    "96b4239409969cfde761c9a3e0b884faa84444b18bee0a63eab7e85e42ac7ba0",
    "6741055327caa285c67df9d4e7c68f8739dfb7c2e5ee6a4f902942da7a4cf84f",
  ],
  // Pre-2026-07 tool-surface refresh: defs before the new tool extensions
  // (fff, code_intel, codegraph, ast_edit, debug, swagger, memory, scratch,
  // slop, netpeek, apply_patch) and the per-profile work: maps were added.
  bulk: ["7a51c7fe125f9ffd03c2f15ddba80b2bb1f40a9aad02be6c0caa448458575283"],
  "codebase-search": ["2aee7712110259e0c457b7e40b5fe9fba74fc56b205d5894fa64a486e0fe019e"],
  "debug-oracle": ["2eefbc8b89031b407f97b4a421dad081aa4f015c064495a00a95854570be86fc"],
  "deep-backend": ["cb4407a04acaf2e74861dbceb8cf66c3c24cb566334cb9f9a18106cf96800391"],
  "deep-frontend": ["690e0080e930e37635953c0c6802a111d2a7d6f6434937d320e6e8f9bfdd9906"],
  "docs-research": ["0230bcbcd1709df61e325ee3524d52f23b2976829cda3d212ca3b278623f1523"],
  execution: ["3b0727a5e8bbdc77853581d8c122f2db44461ca223a0160f2cb446a99c6ea227"],
  orchestrator: ["8578470b7b93e335474ae24df355aa5877497f82df82a3f4588fc831888afcad"],
  planner: ["ae35b10d2b5080ccdb7a8a41ad963cf3e767847a60f5e34e701d115e3e219605"],
  quick: ["e83f263f70b3b004fbdfc0baaf48c55d9c37a8a993df1ac7133f75147b6c17b1"],
  "repo-analyst": ["83d7fb9d4256421aa21b2c5e4090c635c96c1da78e4046fdf6b93e8ae274e771"],
  reviewer: ["78378906297e7db4663292896569d107af24bf2481f18bb124d4b11cef2d443e"],
};

/**
 * Pi's built-in tool names — always part of the roster doctor's known-tool set,
 * even when the live registry can't be read. Unioned with the live
 * `getAllTools()` names at session start to validate a def's `tools:` list.
 */
export const BUILTIN_TOOL_NAMES: readonly string[] = [
  "read",
  "grep",
  "find",
  "ls",
  "bash",
  "edit",
  "write",
];

/**
 * Semantic lint of ONE agent def against the live tool + profile sets (the
 * "roster doctor"). Returns a human-readable diagnostic per violation (empty =
 * clean); the caller notifies each at session start. NEVER mutates the def — an
 * unknown tool still passes through / is stripped as before (`allowedToolsFor`);
 * the point is only to TELL the user, loudly, so a typo is not silent.
 *
 *   - every tool in the def's ToolsSpec — each profile key AND `base`, or the
 *     flat list — must be in `knownTools`; an unknown name warns, naming the
 *     file, the tool, and (for a map) the profile key it sat under.
 *   - every map key must be a known profile (`knownProfiles`) or the literal
 *     `base`; an unknown key warns, naming the file + key.
 * `knownTools === undefined` means the live registry was unreadable → the
 * tool-existence check is skipped (never false-positive); profile-key checks
 * still run.
 */
export function lintAgentDef(
  file: string,
  def: AgentDef,
  knownTools: ReadonlySet<string> | undefined,
  knownProfiles: ReadonlySet<string>,
  activeProfile?: string,
): string[] {
  const issues: string[] = [];
  const spec = def.tools;
  if (spec === undefined) return issues;
  const flagUnknownTool = (tool: string, key?: string): void => {
    if (knownTools === undefined || knownTools.has(tool)) return;
    issues.push(`roster: ${file} — unknown tool "${tool}"${key === undefined ? "" : ` (${key})`}`);
  };
  if (Array.isArray(spec)) {
    for (const tool of spec) flagUnknownTool(tool);
    return issues;
  }
  for (const key of Object.keys(spec)) {
    if (key !== "base" && !knownProfiles.has(key)) {
      issues.push(`roster: ${file} — unknown profile "${key}"`);
    }
  }
  // Tool-name validation ONLY against the list the ACTIVE profile resolves to:
  // other profiles legitimately reference tools that only load under THEIR
  // extension gate (e.g. general's `work:` list names atlassian, which isn't
  // registered on a personal-profile session) — checking every key against
  // this session's live tool set is a false positive by construction.
  const activeList = resolveTools(spec, activeProfile);
  const activeKey =
    activeProfile !== undefined && spec[activeProfile] !== undefined ? activeProfile : "base";
  for (const tool of activeList ?? []) flagUnknownTool(tool, activeKey);
  return issues;
}

/** A `.md` file that could not be parsed — surfaced as a startup diagnostic. */
export interface AgentDefDiagnostic {
  file: string;
  reason: string;
}

export interface LoadedDefs {
  defs: Map<string, AgentDef>;
  diagnostics: AgentDefDiagnostic[];
}

/**
 * Load every `.md` def across `dirs` in order; later dirs win on name collision
 * (callers pass `[user, project]` for project-over-user precedence). A file
 * whose YAML frontmatter is malformed is skipped and recorded as a diagnostic —
 * the load itself never throws.
 */
export function loadAgentDefsFromDirs(dirs: readonly string[]): LoadedDefs {
  const defs = new Map<string, AgentDef>();
  const diagnostics: AgentDefDiagnostic[] = [];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries.toSorted()) {
      if (!entry.endsWith(".md")) continue;
      const file = join(dir, entry);
      let def: AgentDef;
      try {
        def = parseAgentDef(readFileSync(file, "utf8"), entry.replace(/\.md$/, ""));
      } catch (error) {
        diagnostics.push({
          file,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      defs.set(def.name, def);
    }
  }
  return { defs, diagnostics };
}
