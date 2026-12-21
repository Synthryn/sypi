import { choiceSetting, sensitive, textSetting, type SettingDefinition } from "../registry.ts";
import { svg } from "./diagrams.ts";
import {
  MAX_APPENDED_INSTRUCTIONS,
  PERSONALITIES,
} from "../../../../../packages/runtime/src/context/prompt-additions.ts";

const RESTART = " Read when the runtime starts.";
const base = { scopes: ["global", "profile", "live"], hot: false } as const;

/** The tools the agent may be offered, in the order the permissions page lists them. */
export const TOOL_NAMES = [
  "read",
  "search",
  "workspace_search",
  "glob",
  "edit",
  "write",
  "command",
  "todo",
  "wait",
] as const;
const NAMES = TOOL_NAMES.join("|");

export const toolsAllowed = sensitive(
  textSetting({
    id: "tools.allowed",
    default: "",
    empty: true,
    pattern: new RegExp(`^(?:${NAMES})(?:,(?:${NAMES}))*$`, "u"),
    expect: `a comma-separated list of tools: ${TOOL_NAMES.join(", ")}`,
    description: `The only tools the agent is offered; empty offers all of them. Tools left out are withheld, and leaving out command also withholds wait. Also set by the permissions page and --tools.${RESTART}`,
    ui: { tab: "Runtime", group: "Tools", label: "Tools allowed" },
    ...base,
  }),
);

export const instructionsAppend = sensitive(
  textSetting({
    id: "instructions.append",
    default: "",
    empty: true,
    // Counted in UTF-16 units, as the runtime counts it: an emoji counts as two.
    pattern: new RegExp(`^[^\\0]{0,${MAX_APPENDED_INSTRUCTIONS}}$`),
    expect: `text of at most ${MAX_APPENDED_INSTRUCTIONS} characters`,
    description: `Text added to the agent's instructions after the base ones; it never replaces or removes them. Also set by --append-instructions.${RESTART}`,
    ui: { tab: "Runtime", group: "Instructions", label: "Added instructions" },
    ...base,
  }),
);

export const promptPersonality = choiceSetting({
  id: "prompt.personality",
  default: "default",
  options: PERSONALITIES,
  description: `One style sentence added to the agent's instructions: concise, friendly or direct, or custom to add your own text from Personality text. Default adds nothing.${RESTART}`,
  ui: { tab: "Runtime", group: "Instructions", label: "Personality" },
  ...base,
});

export const promptPersonalityText = textSetting({
  id: "prompt.personalityText",
  default: "",
  empty: true,
  pattern: new RegExp(`^[^\\0]{0,${MAX_APPENDED_INSTRUCTIONS}}$`),
  expect: `text of at most ${MAX_APPENDED_INSTRUCTIONS} characters`,
  description: `Your own style text (an output style: tone, length, format), added after the base instructions when Personality is custom. It never replaces them.${RESTART}`,
  ui: { tab: "Runtime", group: "Instructions", label: "Personality text" },
  ...base,
});

export const contextBasePrompt = sensitive(
  textSetting({
    id: "context.basePrompt",
    default: "builtin",
    empty: false,
    description: `The agent's built-in base instructions: builtin keeps them, off drops them, a path to a markdown file (relative to the workspace) replaces them, or text: followed by words is the replacement itself. Profile instructions and the sections for the tools on offer are unaffected. A missing, unreadable or empty file keeps the built-in base and prints a warning. Also set by --system-prompt. Read again when the setting changes.`,
    ui: { tab: "Runtime", group: "Instructions", label: "Base prompt" },
    ...base,
  }),
);

export const PROMPT_KNOB_SETTINGS = [
  toolsAllowed,
  instructionsAppend,
  promptPersonality,
  promptPersonalityText,
  contextBasePrompt,
] as const;

/** The tool and instruction choices the runtime is launched with, in the field names its `--tuning` argument reads. */
export function promptKnobsTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
): Record<string, unknown> {
  return {
    allowTools: get(toolsAllowed)
      .split(",")
      .filter((name) => name !== ""),
    appendInstructions: get(instructionsAppend),
    basePrompt: get(contextBasePrompt),
    personality: get(promptPersonality),
    personalityText: get(promptPersonalityText),
    inviteSvg: get(svg),
  };
}
