/**
 * Package-owned policy for subagent roster tool declarations.
 *
 * Loading roster files and deciding which directories are trusted remain host
 * responsibilities. This module owns the portable declaration format and
 * linting rules so every runtime surface reaches the same policy.
 */

/** A flat tool list or per-profile lists with a `base` fallback. */
export type ToolsSpec = string[] | Record<string, string[]>;

/** Resolve a declaration for one profile without reading host state. */
export function resolveTools(tools: ToolsSpec | undefined, profile?: string): string[] | undefined {
  if (tools === undefined || Array.isArray(tools)) return tools;
  const byProfile = profile === undefined ? undefined : tools[profile];
  return byProfile ?? tools["base"];
}

/** Core tool names always understood by a roster declaration. */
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

/** Optional shipped capabilities valid even when their extension is disabled. */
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

/** Union live registrations with known portable capabilities. */
export function rosterKnownTools(live: readonly string[]): ReadonlySet<string> {
  return new Set([
    ...BUILTIN_TOOL_NAMES,
    ...ROSTER_OPTIONAL_TOOL_CATALOG.map(({ tool }) => tool),
    ...live,
  ]);
}

/** Inspect one declaration against the active profile and live registry. */
export function lintRosterTools(
  file: string,
  tools: ToolsSpec | undefined,
  knownTools: ReadonlySet<string> | undefined,
  knownProfiles: ReadonlySet<string>,
  activeProfile?: string,
): string[] {
  if (tools === undefined) return [];
  const issues: string[] = [];
  const flagUnknownTool = (tool: string, key?: string): void => {
    if (knownTools === undefined || knownTools.has(tool)) return;
    issues.push(`roster: ${file} — unknown tool "${tool}"${key === undefined ? "" : ` (${key})`}`);
  };
  if (Array.isArray(tools)) {
    for (const tool of tools) flagUnknownTool(tool);
    return issues;
  }
  for (const key of Object.keys(tools)) {
    if (key !== "base" && !knownProfiles.has(key)) {
      issues.push(`roster: ${file} — unknown profile "${key}"`);
    }
  }
  const activeList = resolveTools(tools, activeProfile);
  const activeKey =
    activeProfile !== undefined && tools[activeProfile] !== undefined ? activeProfile : "base";
  for (const tool of activeList ?? []) flagUnknownTool(tool, activeKey);
  return issues;
}
