import { OUTLINE_LANGUAGES } from "./scan.ts";
import { GRAMMAR_NAMES } from "./grammars.ts";
import { PRESETS } from "./presets.ts";

export interface Limits {
  maxFiles: number;
  maxMatches: number;
  requestTimeoutSeconds: number;
  maxFileBytes: number;
  snippetLines: number;
  diagnosticsMaxFiles: number;
  outlineMaxSymbols: number;
  repoMapBudget: number;
  /** Opt-in: add a map of the workspace's top symbols to each request. */
  repoMap: boolean;
  /** After a write (or an edit) by the agent, add the new language-server errors to its next request. */
  diagnosticsOnWrite: boolean;
  diagnosticsOnEdit: boolean;
  /** Report only errors not reported before for that file in the session. */
  diagnosticsDedupe: boolean;
  /** Also check what a subagent wrote or edited, for that subagent's next request. */
  diagnosticsSubagentEdits: boolean;
  /** Longest wait for the checks of one request. */
  diagnosticsBudgetMs: number;
  /** After the agent reads a large file, add its outline to its next request. */
  outlineOnRead: boolean;
  outlineOnReadMinBytes: number;
  /** Languages `code.outline` reads. */
  outlineLanguages: string[];
  /** Languages `code.ast-search` and `code.ast-rewrite` work on; all but TypeScript and JavaScript download a grammar first. */
  languages: string[];
  /** Language ids whose ready-made server preset the user enabled. */
  serverPresets: string[];
  /** Offer to launch a known language server that is not listed in `serverPresets` (the person still has to agree). */
  serverPrompt: boolean;
  /** Prefer a server found under the workspace (`node_modules/.bin`, `.venv/bin`, `vendor/bin`) over one on `PATH`. */
  localBinaries: boolean;
  /** Read the workspace's `.sypi/lsp.json` server file. */
  projectServers: boolean;
  /** Longest wait for a push-only server's diagnostics after a file is opened and saved. */
  diagnosticsPushWaitMs: number;
  /** After an edit leaves a new syntax break, ask the fast model to repair just that region. */
  syntaxRepair: boolean;
  /** Longest region (in lines) the repair is asked for; a larger break is only reported. */
  syntaxRepairMaxLines: number;
  /** Offer `code.ask`; read when the package starts. */
  ask: boolean;
  /** Candidates, bytes read, seconds and model calls one `code.ask` may spend. */
  askMaxCandidates: number;
  askMaxBytes: number;
  askBudgetSeconds: number;
  askModelCalls: number;
  /** Show the Fix all button on the diagnostics panel; nothing runs until the person presses it. */
  diagnosticsFixAll: boolean;
  /** Most files (one helper each) one Fix all press takes on, worst first. */
  diagnosticsFixMaxFiles: number;
}
const STRUCTURAL_DEFAULT = ["typescript", "javascript"];
const STRUCTURAL_LANGUAGES = [...STRUCTURAL_DEFAULT, ...GRAMMAR_NAMES];
export const DEFAULT_LIMITS: Limits = {
  maxFiles: 50,
  maxMatches: 500,
  requestTimeoutSeconds: 15,
  maxFileBytes: 1024 * 1024,
  snippetLines: 10,
  diagnosticsMaxFiles: 10,
  outlineMaxSymbols: 100,
  repoMapBudget: 1000,
  repoMap: false,
  diagnosticsOnWrite: false,
  diagnosticsOnEdit: false,
  diagnosticsDedupe: true,
  diagnosticsSubagentEdits: true,
  diagnosticsBudgetMs: 3000,
  outlineOnRead: false,
  outlineOnReadMinBytes: 20000,
  outlineLanguages: [...OUTLINE_LANGUAGES],
  languages: [...STRUCTURAL_DEFAULT],
  serverPresets: [],
  serverPrompt: true,
  localBinaries: true,
  projectServers: true,
  diagnosticsPushWaitMs: 2000,
  syntaxRepair: false,
  syntaxRepairMaxLines: 30,
  ask: false,
  askMaxCandidates: 30,
  askMaxBytes: 4 * 1024 * 1024,
  askBudgetSeconds: 30,
  askModelCalls: 2,
  diagnosticsFixAll: false,
  diagnosticsFixMaxFiles: 5,
};
const RANGES = {
  maxFiles: [1, 100],
  maxMatches: [1, 2000],
  requestTimeoutSeconds: [1, 120],
  maxFileBytes: [65536, 8388608],
  snippetLines: [0, 50],
  diagnosticsMaxFiles: [1, 20],
  outlineMaxSymbols: [1, 200],
  repoMapBudget: [200, 8000],
  diagnosticsBudgetMs: [200, 4000],
  outlineOnReadMinBytes: [1024, 1048576],
  diagnosticsPushWaitMs: [100, 10000],
  syntaxRepairMaxLines: [1, 200],
  askMaxCandidates: [5, 100],
  askMaxBytes: [65536, 67108864],
  askBudgetSeconds: [2, 120],
  askModelCalls: [1, 3],
  diagnosticsFixMaxFiles: [1, 10],
} as const;
type Ranged = keyof typeof RANGES;
const FLAGS = [
  "repoMap",
  "diagnosticsOnWrite",
  "diagnosticsOnEdit",
  "diagnosticsDedupe",
  "diagnosticsSubagentEdits",
  "outlineOnRead",
  "serverPrompt",
  "localBinaries",
  "projectServers",
  "syntaxRepair",
  "ask",
  "diagnosticsFixAll",
] as const;

/** The package settings that bound the tools; an absent one keeps its default. */
export function limitsOf(value: unknown): Limits {
  const given = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  const limits = { ...DEFAULT_LIMITS };
  for (const key of Object.keys(RANGES) as Ranged[]) {
    const item = given[key];
    if (item === undefined) continue;
    const [min, max] = RANGES[key];
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < min || item > max)
      throw new Error(`${key} must be a whole number from ${min} to ${max}`);
    limits[key] = item;
  }
  for (const key of FLAGS) {
    const item = given[key];
    if (item === undefined) continue;
    if (typeof item !== "boolean") throw new Error(`${key} must be on or off`);
    limits[key] = item;
  }
  const languages = given["outlineLanguages"];
  if (languages !== undefined) {
    if (typeof languages !== "string")
      throw new Error("outlineLanguages must be a comma-separated list");
    limits.outlineLanguages = languages
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean);
    const unknown = limits.outlineLanguages.find((name) => !OUTLINE_LANGUAGES.includes(name));
    if (unknown !== undefined)
      throw new Error(
        `outlineLanguages: unknown language "${unknown}"; use ${OUTLINE_LANGUAGES.join(", ")}`,
      );
  }
  const structural = given["languages"];
  if (structural !== undefined) {
    if (typeof structural !== "string") throw new Error("languages must be a comma-separated list");
    limits.languages = structural
      .split(",")
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean);
    const unknown = limits.languages.find((name) => !STRUCTURAL_LANGUAGES.includes(name));
    if (unknown !== undefined)
      throw new Error(
        `languages: unknown language "${unknown}"; use ${STRUCTURAL_LANGUAGES.join(", ")}`,
      );
  }
  const presets = given["serverPresets"];
  if (presets !== undefined) {
    if (typeof presets !== "string")
      throw new Error("serverPresets must be a comma-separated list");
    limits.serverPresets = presets
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    const unknown = limits.serverPresets.find((name) => !(name in PRESETS));
    if (unknown !== undefined)
      throw new Error(
        `serverPresets: unknown preset "${unknown}"; use ${Object.keys(PRESETS).join(", ")}`,
      );
  }
  return limits;
}
