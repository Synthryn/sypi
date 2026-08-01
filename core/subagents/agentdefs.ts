/**
 * sypi-core/subagents/agentdefs — markdown agent definitions.
 *
 * An agent def is a `.md` file: YAML frontmatter (name, description, tools,
 * spawns, model, effort, fallback) then a body that is the system prompt.
 * Three sources merge (built-in `agents/*.md`, user-global roster overrides,
 * project overrides), later winning on name collision; malformed YAML is
 * reported as a diagnostic, never crashing the load.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { parseFrontmatter } from "@synthryn/sypi-coding-agent";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import { getBundledRosterDir } from "@synthryn/sypi-coding-agent/extension-api";
import { agentDir, projectOverrideDir, stateDir } from "../paths.ts";
import { DEFAULT_PROFILE } from "../profile.ts";

/** Pi's thinking-level union — derived from `getThinkingLevel`'s return type
 *  so it stays compile-checked against the host, no parallel enum. */
export type EffortLevel = ReturnType<ExtensionAPI["getThinkingLevel"]>;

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

/** A def's tool allowlist: a flat list (same on every profile) or a
 *  per-profile map keyed by name with a `base` default (each value is a full
 *  list, no additive syntax). Resolved at spawn time by `resolveTools`. */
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

/** Resolve a def's tool spec to a flat list for a profile: a flat list is
 *  profile-independent; a map picks the profile's key, else `base`. */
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
  /** Agent names this agent may delegate to via the `agent` tool — a pure
   *  name-allowlist surfaced into the child's prompt. */
  spawns?: string[];
  /** Whether this agent may spawn subagents: `agent` survives in the tool
   *  allowlist only when true — absent/false strips it entirely. `spawns`
   *  above then further restricts a delegate's targets. */
  delegate?: boolean;
  model?: string;
  effort?: EffortLevel;
  /** Ordered fallback chain, walked when the primary's provider isn't authed. */
  fallback?: FallbackStep[];
  /** The body of the file — the agent's system prompt. */
  prompt: string;
}

/** Parse one fallback reference: `provider/model[@effort]`, or a bare alias
 *  like `Terra@medium`. OpenRouter models keep their inner slash. */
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

/** A YAML value normalised to a string list: a real sequence or a
 *  comma-separated scalar. Empty lists collapse to undefined. */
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

/** A YAML `tools:` value normalised to a `ToolsSpec`: a scalar/list stays flat;
 *  a map (profile → list) becomes `Record<string, string[]>`. */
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

/** Parse one agent def from `.md` text; falls back to `fallbackName` when
 *  frontmatter omits `name`. Throws only on malformed YAML. */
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

/** Serialize a `ToolsSpec` to frontmatter lines: a flat list becomes one
 *  comma-scalar line; a map becomes an indented `key: a, b` line per entry. */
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

/** Rewrite ONLY the `tools:` field of a roster `.md` file's frontmatter,
 *  leaving every other line and the body byte-for-byte. Converts to a
 *  `{base, <profile>}` map only when the profile's tools diverge from base. */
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

/** Built-in `agents/` dir (the roster roles, source of truth). Resolved
 *  relative to this file, so it never collides with Pi's user agents dir. */
export function repoAgentsDir(): string {
  return getBundledRosterDir();
}

/** Retired user-agent location, kept
 *  only so callers/tests can assert it's no longer part of the load path. */
export function userAgentsDir(): string {
  return join(agentDir(), "agents");
}

/** User-global roster dir, seeded from `repoAgentsDir()` on first run and
 *  never clobbered thereafter — a role's prompt is a plain file edit here. */
export function rosterDir(): string {
  return join(stateDir("subagents"), "roster");
}

/** Project agent-def dir, only while its project override is trusted. */
export function projectAgentsDir(cwd: string, projectTrusted = false): string | undefined {
  if (!projectTrusted) return undefined;
  const override = projectOverrideDir(cwd);
  return override === undefined ? undefined : join(override, "agents");
}

/** One renamed role's old bundled seed body, keyed by its OLD role id — used
 *  by `seedRoster()` to migrate an untouched old seed file to the rename
 *  without clobbering a user's edit. Empty until a role is actually renamed. */
export const RENAMED_ROLE_SEEDS: Readonly<
  Record<string, { readonly to: string; readonly body: string }>
> = {};

/** Known prior bundled FILE-content sha256 hashes per role id, so
 *  `seedRoster()` can prove a pre-sidecar file is an unedited old bundle and
 *  adopt the current one immediately rather than deferring a run. */
export const PRIOR_ROSTER_FILE_HASHES: Readonly<Record<string, readonly string[]>> = {
  general: [
    "96b4239409969cfde761c9a3e0b884faa84444b18bee0a63eab7e85e42ac7ba0",
    "6741055327caa285c67df9d4e7c68f8739dfb7c2e5ee6a4f902942da7a4cf84f",
    "c589492264086480ad1247cb39937a9c1d80629cc5fbb9001a11d3cf3641e9dd",
  ],
  bulk: [
    "7a51c7fe125f9ffd03c2f15ddba80b2bb1f40a9aad02be6c0caa448458575283",
    "f32d305cf69575b988406d299e93b0ff510728fac1f4987c7efa71fa6a8d6ad1",
  ],
  "codebase-search": [
    "2aee7712110259e0c457b7e40b5fe9fba74fc56b205d5894fa64a486e0fe019e",
    "5c77cf743e571121e1af57cd2bfc53230bb891ff49c70647aeda3e0e7c97b824",
  ],
  "debug-oracle": ["2eefbc8b89031b407f97b4a421dad081aa4f015c064495a00a95854570be86fc"],
  "deep-backend": [
    "cb4407a04acaf2e74861dbceb8cf66c3c24cb566334cb9f9a18106cf96800391",
    "fe5013928f272bd30294e7dcfe2423738cda5c9a67ee9a169391f05edddcddb9",
  ],
  "deep-frontend": [
    "690e0080e930e37635953c0c6802a111d2a7d6f6434937d320e6e8f9bfdd9906",
    "af5006b198ceb1c127a8f5399a94e5dbca08570596fe7058e04025d5281843a4",
  ],
  "docs-research": ["0230bcbcd1709df61e325ee3524d52f23b2976829cda3d212ca3b278623f1523"],
  execution: [
    "3b0727a5e8bbdc77853581d8c122f2db44461ca223a0160f2cb446a99c6ea227",
    "96d603b2170c4fb3ee93bc235c6479f2c3d3e292896bc80db6f04c4604e8c27a",
  ],
  orchestrator: ["8578470b7b93e335474ae24df355aa5877497f82df82a3f4588fc831888afcad"],
  planner: [
    "ae35b10d2b5080ccdb7a8a41ad963cf3e767847a60f5e34e701d115e3e219605",
    "6c3966b3ea6bdac6ed94aeae8a80ff4d68eed8cdbb715b1b27fa66b087ed4700",
  ],
  quick: ["e83f263f70b3b004fbdfc0baaf48c55d9c37a8a993df1ac7133f75147b6c17b1"],
  "repo-analyst": [
    "83d7fb9d4256421aa21b2c5e4090c635c96c1da78e4046fdf6b93e8ae274e771",
    "0334bb1758b1908caf069674bae2d6f50182fcd0772926b912c0e266bd54d7fc",
  ],
  reviewer: ["78378906297e7db4663292896569d107af24bf2481f18bb124d4b11cef2d443e"],
};

/** Core tool names — always part of the roster doctor's known-tool set,
 *  unioned with the live `getAllTools()` names at session start. */
export const BUILTIN_TOOL_NAMES: readonly string[] = [
  "read",
  "grep",
  "find",
  "ls",
  "bash",
  "edit",
  "write",
  "apply_patch",
];

/**
 * Optional SyPi tools the bundled roster may name. Their packages are not
 * always installed or enabled for a profile, but that never makes a roster
 * spelling invalid. Live registrations are still added by the caller.
 */
export const ROSTER_OPTIONAL_TOOL_CATALOG = [
  { tool: "web", extension: "sypi-web" },
  { tool: "code_intel", extension: "sypi-code-intel" },
  { tool: "codegraph", extension: "@synthryn/sypi-codegraph" },
  { tool: "ast_edit", extension: "sypi-ast-edit" },
  { tool: "debug", extension: "sypi-debug" },
  { tool: "netpeek", extension: "sypi-netpeek" },
  { tool: "tasks", extension: "@synthryn/sypi-tasks" },
  { tool: "memory", extension: "sypi-memory" },
  { tool: "scratch", extension: "sypi-scratch" },
  { tool: "slop", extension: "sypi-slop" },
  { tool: "atlassian", extension: "sypi-atlassian" },
  { tool: "mysql", extension: "sypi-mysql" },
  { tool: "swagger", extension: "sypi-swagger" },
] as const;

/**
 * Roster validation recognizes shipped optional capability names even when a
 * profile gate, an absent package, or a startup ordering leaves them out of
 * the live registry. A miss outside this catalog remains actionable.
 */
export function rosterKnownTools(live: readonly string[]): ReadonlySet<string> {
  return new Set([
    ...BUILTIN_TOOL_NAMES,
    ...ROSTER_OPTIONAL_TOOL_CATALOG.map(({ tool }) => tool),
    ...live,
  ]);
}

/** Semantic lint of one agent def against the live tool + profile sets (the
 *  "roster doctor"). Never mutates the def — only warns loudly on a typo. */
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
  // Tool-name validation only against the active profile's resolved list —
  // other profiles legitimately reference tools only registered under their
  // own extension gate.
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

/** Load every `.md` def across `dirs` in order; later dirs win on name
 *  collision. Malformed YAML is skipped and recorded as a diagnostic. */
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
