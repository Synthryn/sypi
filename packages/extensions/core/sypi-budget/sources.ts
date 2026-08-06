/**
 * sypi-budget/sources — turn an assembled prefix into declared budget sources.
 *
 * Two roles are not negotiable and are marked required: the system prompt and
 * the host's own tools. Everything else is a candidate, and MCP tool schemas
 * are the interesting case — they are grouped per server, because a server is
 * the unit a user can actually add or remove.
 *
 * A group is also priced per tool, because "the host tools cost 9k" is not an
 * answer to where the tokens went and "this one tool's parameter schema costs
 * 2.1k of it" is.
 */
import { estimateTokens, type TokenizerFamily, worstCaseTokens } from "@synthryn/sypi-ai";
import type { BudgetSource, SourcePart } from "./budget.ts";

/** The slice of a registered tool that costs prefix tokens on every request. */
export interface ToolSlice {
  readonly name: string;
  readonly description: string;
  /** Serialized parameter schema — usually the bulk of a tool's cost. */
  readonly parametersJson: string;
  readonly guidelines: readonly string[];
}

/** Default value per source kind, overridden per id from the profile. */
const DEFAULT_VALUES = {
  system: 100,
  builtin: 100,
  extension: 60,
  mcp: 40,
} as const;

/**
 * Server name from an MCP tool name. Both `<server>__<tool>` and the
 * `mcp__<server>__<tool>` variant are in the wild, so the `mcp` prefix is only
 * stripped when a third segment proves it was a prefix and not the server
 * itself. Must agree with sypi-context's copy — the /budget and /tokens reports
 * attribute the same tool, and a disagreement puts one tool under two servers.
 */
export function mcpServerOf(toolName: string): string | undefined {
  const parts = toolName.split("__");
  if (parts.length < 2) return undefined;
  const server = parts[0] === "mcp" && parts.length >= 3 ? parts[1] : parts[0];
  return server === undefined || server.length === 0 ? undefined : server;
}

function toolText(tool: ToolSlice): string {
  return [tool.name, tool.description, tool.parametersJson, ...tool.guidelines].join("\n");
}

function makeSource(
  id: string,
  label: string,
  required: boolean,
  value: number,
  text: string,
  family: TokenizerFamily,
  parts: readonly SourcePart[] = [],
): BudgetSource {
  const estimate = estimateTokens(text, family);
  return {
    id,
    label,
    required,
    value,
    estimate,
    worstCase: worstCaseTokens(estimate, family),
    parts,
  };
}

/** Price one tool on its own, so a group can say which member is expensive. */
function toolPart(tool: ToolSlice, family: TokenizerFamily): SourcePart {
  const estimate = estimateTokens(toolText(tool), family);
  return {
    id: `tool:${tool.name}`,
    label: tool.name,
    estimate,
    worstCase: worstCaseTokens(estimate, family),
  };
}

export interface CarveOptions {
  readonly systemPrompt: string;
  readonly tools: readonly ToolSlice[];
  readonly family: TokenizerFamily;
  /** Per-id value overrides from the profile. */
  readonly values: Readonly<Record<string, number>>;
  /** Extra optional sources a caller wants ranked alongside the prefix. */
  readonly extra?: readonly BudgetSource[];
}

/** Declare every observable prefix source, ready for ranking. */
export function carveSources(options: CarveOptions): readonly BudgetSource[] {
  const { systemPrompt, tools, family, values } = options;
  const valueOf = (id: string, fallback: number): number => values[id] ?? fallback;

  const sources: BudgetSource[] = [
    makeSource(
      "system-prompt",
      "system prompt",
      true,
      valueOf("system-prompt", DEFAULT_VALUES.system),
      systemPrompt,
      family,
    ),
  ];

  const groups = new Map<
    string,
    { label: string; required: boolean; value: number; text: string[]; parts: SourcePart[] }
  >();
  for (const tool of tools) {
    const server = mcpServerOf(tool.name);
    const id = server === undefined ? "builtin-tools" : `mcp:${server}`;
    const existing = groups.get(id);
    if (existing === undefined) {
      groups.set(id, {
        label: server === undefined ? "host tools" : `mcp ${server}`,
        required: server === undefined,
        value: valueOf(id, server === undefined ? DEFAULT_VALUES.builtin : DEFAULT_VALUES.mcp),
        text: [toolText(tool)],
        parts: [toolPart(tool, family)],
      });
      continue;
    }
    existing.text.push(toolText(tool));
    existing.parts.push(toolPart(tool, family));
  }

  for (const [id, group] of groups) {
    sources.push(
      makeSource(
        id,
        group.label,
        group.required,
        group.value,
        group.text.join("\n"),
        family,
        group.parts.toSorted((a, b) => b.worstCase - a.worstCase || a.id.localeCompare(b.id)),
      ),
    );
  }

  return options.extra === undefined ? sources : [...sources, ...options.extra];
}

/** A caller-declared optional source, sized with the same estimator. */
export function declareSource(
  id: string,
  label: string,
  value: number,
  text: string,
  family: TokenizerFamily,
): BudgetSource {
  return makeSource(id, label, false, value, text, family);
}

export const EXTENSION_SOURCE_VALUE = DEFAULT_VALUES.extension;
