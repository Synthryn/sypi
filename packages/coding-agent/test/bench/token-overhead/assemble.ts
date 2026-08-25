/**
 * Token-overhead benchmark: faithful prompt assembly.
 *
 * Assembles the exact system message and provider tools block the product
 * sends for a session, using the product's own builders and resource loader,
 * and reconstructs the upstream pi baseline with the same inputs so the
 * wrapper overhead can be decomposed per component.
 *
 * Local only: no network, no model calls. Token counts use the product's own
 * tokenizer estimate (cl100k proxy for the uncalibrated deepseek family).
 */

import { createJiti } from "jiti/static";
import { join, resolve } from "node:path";
import { estimateTokens, tokenizerFamily } from "@synthryn/sypi-ai";
import {
  composeSessionPrompt,
  readSessionPromptSwitches,
  SESSION_PROMPT_PREFIX_TOKEN_BUDGET,
} from "../../../src/core/session-prompt.ts";
import { MINIMAL_SOLUTION_RULE, TERSE_OUTPUT_RULE } from "../../../src/core/session-style.ts";
import { buildSystemPrompt } from "../../../src/core/system-prompt.ts";
import { resolveBundledCorePackageSources } from "../../../src/core/bundled-extensions.ts";
import { DefaultResourceLoader } from "../../../src/core/resource-loader.ts";
import {
  createAskUserToolDefinition,
  type AskUserToolAdapter,
} from "../../../src/core/tools/ask-user.ts";
import {
  createSubagentToolDefinition,
  type SubagentToolAdapter,
} from "../../../src/core/tools/subagent.ts";
import { createAllToolDefinitions, type ToolDef } from "../../../src/core/tools/index.ts";
import type { ToolDefinition } from "../../../src/core/extensions/tool-types.ts";
import type { Extension } from "../../../src/core/extensions/types.ts";

/**
 * The measured slice of a tool definition. Normalizes the heterogeneous
 * generic types (ToolDef, ToolDefinition<...>, extension entries) to one
 * structural shape the wire serializer and counter can consume.
 */
interface MeasuredTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: unknown;
  readonly promptSnippet: string | undefined;
  readonly promptGuidelines: readonly string[] | undefined;
}

function toMeasured(definition: ToolDef | ToolDefinition): MeasuredTool {
  return {
    name: definition.name,
    description: definition.description,
    parameters: definition.parameters,
    promptSnippet: definition.promptSnippet,
    promptGuidelines: definition.promptGuidelines,
  };
}

/** One tool exactly as the openai-completions wire adapter serializes it. */
export interface WireTool {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
    readonly strict: boolean;
  };
}

export interface AssemblyInputs {
  readonly cwd: string;
  readonly agentDir: string;
  readonly model: string;
}

export interface ComponentCount {
  readonly tokens: number;
  readonly chars: number;
  readonly bytes: number;
}

export interface ToolContribution {
  readonly name: string;
  readonly source: string;
  readonly count: ComponentCount;
}

export interface PromptSnapshot {
  readonly label: string;
  readonly systemMessage: string;
  readonly wireTools: readonly WireTool[];
  readonly counts: {
    readonly system: ComponentCount;
    readonly toolsBlock: ComponentCount;
    readonly prefix: ComponentCount;
  };
}

export interface Decomposition {
  readonly standingRules: ComponentCount;
  readonly guidelineRules: ComponentCount;
  readonly terseStyle: ComponentCount;
  readonly minimalStyle: ComponentCount;
  readonly packagePolicyTotal: ComponentCount;
  readonly packagePolicyBudget: number;
  readonly contextFiles: ComponentCount;
  readonly skills: ComponentCount;
  readonly toolSnippets: ComponentCount;
  readonly perTool: readonly ToolContribution[];
  readonly extensionToolsByPackage: ReadonlyArray<{
    readonly packageName: string;
    readonly count: ComponentCount;
  }>;
}

export interface AssemblyResult {
  readonly model: string;
  readonly switches: {
    readonly guidelines: boolean;
    readonly terseOutput: boolean;
    readonly minimalSolution: boolean;
    readonly docs: boolean;
  };
  readonly contextFiles: readonly string[];
  readonly skillCount: number;
  readonly extensionCount: number;
  readonly activeToolCount: number;
  readonly sypi: PromptSnapshot;
  readonly pi: PromptSnapshot;
  readonly decomposition: Decomposition;
  readonly deltaSypiOverPi: ComponentCount;
}

/** Token estimate for one string under the deepseek tokenizer family proxy. */
export function countTokens(text: string): ComponentCount {
  return count(text);
}

function count(text: string): ComponentCount {
  return {
    tokens: estimateTokens(text, tokenizerFamily("deepseek-v4-flash")),
    chars: text.length,
    bytes: Buffer.byteLength(text, "utf8"),
  };
}

function wireTools(definitions: readonly MeasuredTool[]): WireTool[] {
  return definitions.map((definition) => ({
    type: "function",
    function: {
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters as unknown as Record<string, unknown>,
      // convertTools sets strict: false unless the tool declares json_schema
      // constrained sampling (none of the measured tools do).
      strict: false,
    },
  }));
}

function definitionSnippets(definitions: readonly MeasuredTool[]): {
  readonly snippets: Record<string, string>;
  readonly guidelines: string[];
} {
  const snippets: Record<string, string> = {};
  const guidelines: string[] = [];
  for (const definition of definitions) {
    const snippet = definition.promptSnippet?.trim();
    if (snippet !== undefined && snippet !== "") {
      snippets[definition.name] = snippet;
    }
    for (const guideline of definition.promptGuidelines ?? []) {
      const trimmed = guideline.trim();
      if (trimmed !== "") guidelines.push(trimmed);
    }
  }
  return { snippets, guidelines };
}

function snippetsText(snippets: Record<string, string>): string {
  return Object.entries(snippets)
    .map(([name, snippet]) => `${name}: ${snippet}`)
    .join("\n");
}

const EMPTY_SWITCHES = {
  guidelines: false,
  terseOutput: false,
  minimalSolution: false,
  docs: false,
} as const;

function countOf(text: string): ComponentCount {
  return count(text);
}

function addCounts(...counts: readonly ComponentCount[]): ComponentCount {
  return counts.reduce(
    (sum, current) => ({
      tokens: sum.tokens + current.tokens,
      chars: sum.chars + current.chars,
      bytes: sum.bytes + current.bytes,
    }),
    { tokens: 0, chars: 0, bytes: 0 },
  );
}

/**
 * The host owns these tool names (builtin edit; agent/ask_user via interactive
 * adapters) and filters package-owned registrations of them out of the wire
 * set — mirror of isPackageOwnedTool in agent-session refreshToolRegistry.
 */
const HOST_OWNED_TOOL_NAMES = new Set(["edit", "agent", "ask_user"]);

function extensionToolsByPackage(extensions: readonly Extension[]): Map<string, MeasuredTool[]> {
  const byPackage = new Map<string, MeasuredTool[]>();
  for (const extension of extensions) {
    const definitions = [...extension.tools.values()]
      .map((entry) => toMeasured(entry.definition))
      .filter((definition) => !HOST_OWNED_TOOL_NAMES.has(definition.name));
    if (definitions.length === 0) continue;
    const packageName = packageNameOf(extension.path, extension.sourceInfo.baseDir);
    const existing = byPackage.get(packageName);
    if (existing === undefined) byPackage.set(packageName, definitions);
    else existing.push(...definitions);
  }
  return byPackage;
}

/** Bundled-extension package name from the entry path; baseDir as fallback. */
function packageNameOf(entryPath: string, baseDir: string | undefined): string {
  const segments = entryPath.split(/[\\/]/);
  const marker = segments.indexOf("bundled-extensions");
  if (marker !== -1) {
    const name = segments[marker + 1];
    if (name !== undefined && name !== "") return name;
  }
  if (baseDir !== undefined && baseDir !== "") return baseDir;
  return entryPath;
}

export async function assemble(inputs: AssemblyInputs, piDir: string): Promise<AssemblyResult> {
  const { cwd, agentDir, model } = inputs;

  const bundledSources = await resolveBundledCorePackageSources(agentDir);
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    ...(bundledSources.length === 0 ? {} : { bundledCoreSources: bundledSources }),
  });
  await loader.reload();

  const extensions = loader.getExtensions().extensions;
  const contextFiles = loader.getAgentsFiles().agentsFiles;
  const skills = loader.getSkills().skills;
  const loaderSystemPrompt = loader.getSystemPrompt();
  const loaderAppendSystemPrompt = loader.getAppendSystemPrompt();
  const appendSystemPrompt =
    loaderAppendSystemPrompt.length > 0 ? loaderAppendSystemPrompt.join("\n\n") : undefined;

  const builtinList: MeasuredTool[] = Object.values(createAllToolDefinitions(cwd, {})).map(
    toMeasured,
  );
  const extensionList: MeasuredTool[] = [];
  for (const extension of extensions) {
    for (const entry of extension.tools.values()) {
      const measured = toMeasured(entry.definition);
      if (!HOST_OWNED_TOOL_NAMES.has(measured.name)) extensionList.push(measured);
    }
  }

  // Interactive CLI host tools, adapter-dependent details stubbed (documented).
  // Interactive CLI host tools, adapter-dependent details stubbed (documented).
  const subagentAdapter: SubagentToolAdapter = {
    execute: async () => ({ content: [{ type: "text", text: "stub" }], details: undefined }),
  };
  const askUserAdapter: AskUserToolAdapter = {
    runOverlay: async () => ({ cancelled: false, answers: {}, notes: {} }),
  };
  const hostTools: MeasuredTool[] = [
    toMeasured(createSubagentToolDefinition(subagentAdapter) as ToolDefinition),
    toMeasured(createAskUserToolDefinition(askUserAdapter) as ToolDefinition),
  ];

  const allDefinitions = [...builtinList, ...hostTools, ...extensionList];
  const { snippets, guidelines } = definitionSnippets(allDefinitions);

  const switches = readSessionPromptSwitches({ cwd, agentDir, projectTrusted: true });

  const baseOptions = {
    cwd,
    ...(loaderSystemPrompt === undefined ? {} : { customPrompt: loaderSystemPrompt }),
    ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
    selectedTools: allDefinitions.map((definition) => definition.name),
    toolSnippets: snippets,
    promptGuidelines: guidelines,
    contextFiles,
    skills,
  };

  const basePrompt = buildSystemPrompt(baseOptions);
  const finalPrompt = composeSessionPrompt(basePrompt, model, switches);
  const sypiTools = wireTools(allDefinitions);

  const piModule = await loadPiModule(piDir);
  const piPrompt = piModule.buildSystemPrompt(baseOptions);
  const piTools = wireTools([...builtinList]);

  // Decomposition of the package-owned policy appended by composeSessionPrompt.
  const standingRulesText = composeSessionPrompt("", model, EMPTY_SWITCHES);
  const withGuidelinesText = composeSessionPrompt("", model, {
    guidelines: true,
    terseOutput: false,
    minimalSolution: false,
    docs: false,
  });
  const standingRules = count(standingRulesText);
  const guidelineRulesFull = countOf(withGuidelinesText);
  const guidelineRules: ComponentCount = {
    tokens: guidelineRulesFull.tokens - standingRules.tokens,
    chars: guidelineRulesFull.chars - standingRules.chars,
    bytes: guidelineRulesFull.bytes - standingRules.bytes,
  };
  const terseStyle = count(TERSE_OUTPUT_RULE);
  const minimalStyle = count(MINIMAL_SOLUTION_RULE);
  const packagePolicyTotal = addCounts(standingRules, guidelineRules, terseStyle, minimalStyle);

  // Context files and skills contributions against a bare prompt.
  const bareOptions = { ...baseOptions, contextFiles: [], skills: [] };
  const barePrompt = buildSystemPrompt(bareOptions);
  const noSkillsPrompt = buildSystemPrompt({ ...baseOptions, skills: [] });
  const contextCount = countOf(noSkillsPrompt);
  const fullCount = count(basePrompt);
  const contextFilesCount: ComponentCount = {
    tokens: contextCount.tokens - count(barePrompt).tokens,
    chars: contextCount.chars - count(barePrompt).chars,
    bytes: contextCount.bytes - count(barePrompt).bytes,
  };
  const skillsCount: ComponentCount = {
    tokens: fullCount.tokens - contextCount.tokens,
    chars: fullCount.chars - contextCount.chars,
    bytes: fullCount.bytes - contextCount.bytes,
  };

  const perTool = allDefinitions.map((definition) => ({
    name: definition.name,
    source: builtinList.some((builtin) => builtin.name === definition.name)
      ? "builtin"
      : hostTools.some((host) => host.name === definition.name)
        ? "host"
        : "extension",
    count: count(JSON.stringify(wireTools([definition])[0])),
  }));

  const extensionTools = extensionToolsByPackage(extensions);
  const extensionToolsByPackageCounts = [...extensionTools.entries()].map(
    ([packageName, definitions]) => ({
      packageName,
      count: addCounts(
        ...definitions.map((definition) => count(JSON.stringify(wireTools([definition])[0]))),
      ),
    }),
  );

  const sypiSystem = count(finalPrompt);
  const sypiToolsBlock = count(JSON.stringify(sypiTools));
  const piSystem = count(piPrompt);
  const piToolsBlock = count(JSON.stringify(piTools));

  return {
    model,
    switches: {
      guidelines: switches.guidelines,
      terseOutput: switches.terseOutput,
      minimalSolution: switches.minimalSolution,
      docs: switches.docs,
    },
    contextFiles: contextFiles.map((file) => file.path),
    skillCount: skills.length,
    extensionCount: extensions.length,
    activeToolCount: allDefinitions.length,
    sypi: {
      label: "sypi",
      systemMessage: finalPrompt,
      wireTools: sypiTools,
      counts: {
        system: sypiSystem,
        toolsBlock: sypiToolsBlock,
        prefix: addCounts(sypiSystem, sypiToolsBlock),
      },
    },
    pi: {
      label: "pi",
      systemMessage: piPrompt,
      wireTools: piTools,
      counts: {
        system: piSystem,
        toolsBlock: piToolsBlock,
        prefix: addCounts(piSystem, piToolsBlock),
      },
    },
    decomposition: {
      standingRules,
      guidelineRules,
      terseStyle,
      minimalStyle,
      packagePolicyTotal,
      packagePolicyBudget: SESSION_PROMPT_PREFIX_TOKEN_BUDGET,
      contextFiles: contextFilesCount,
      skills: skillsCount,
      toolSnippets: count(snippetsText(snippets)),
      perTool,
      extensionToolsByPackage: extensionToolsByPackageCounts,
    },
    deltaSypiOverPi: addCounts(
      {
        tokens: sypiSystem.tokens - piSystem.tokens,
        chars: sypiSystem.chars - piSystem.chars,
        bytes: sypiSystem.bytes - piSystem.bytes,
      },
      {
        tokens: sypiToolsBlock.tokens - piToolsBlock.tokens,
        chars: sypiToolsBlock.chars - piToolsBlock.chars,
        bytes: sypiToolsBlock.bytes - piToolsBlock.bytes,
      },
    ),
  };
}

interface PiPromptBuilder {
  buildSystemPrompt(options: {
    cwd: string;
    customPrompt?: string;
    selectedTools?: string[];
    toolSnippets?: Record<string, string>;
    promptGuidelines?: string[];
    appendSystemPrompt?: string;
    contextFiles?: Array<{ path: string; content: string }>;
    skills?: readonly unknown[];
  }): string;
}

async function loadPiModule(piDir: string): Promise<PiPromptBuilder> {
  const entry = resolve(join(piDir, "packages", "coding-agent", "src", "core", "system-prompt.ts"));
  // The pi checkout carries no node_modules; its config/skills graph imports
  // cross-spawn, ignore, and yaml, which resolve against this repo's tree.
  const rootNodeModules = join(import.meta.dirname, "..", "..", "..", "..", "..", "node_modules");
  const jiti = createJiti(import.meta.url, {
    alias: {
      "cross-spawn": join(rootNodeModules, "cross-spawn", "index.js"),
      ignore: join(rootNodeModules, "ignore", "index.js"),
      yaml: join(rootNodeModules, "yaml", "dist", "index.js"),
    },
  });
  const loaded = (await jiti.import(entry)) as unknown;
  if (typeof loaded !== "object" || loaded === null) {
    throw new Error(`pi baseline module at ${entry} did not export a namespace`);
  }
  const build = (loaded as Readonly<Record<string, unknown>>).buildSystemPrompt;
  if (typeof build !== "function") {
    throw new Error(`pi baseline module at ${entry} has no buildSystemPrompt export`);
  }
  return { buildSystemPrompt: build as PiPromptBuilder["buildSystemPrompt"] };
}
