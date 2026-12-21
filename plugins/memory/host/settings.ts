import type { RankSettings } from "./rank.ts";

/** What the user sets under Settings → Package settings for `memory`; every field is optional. */
export interface Settings extends RankSettings {
  /** Inject the best-matching memories into each request. */
  readonly autoRecall: boolean;
  /** `project`: memories saved in one project are recalled only there; `profile`: everywhere. */
  readonly scope: "project" | "profile";
  /** Most memories auto-recall injects. */
  readonly recallTopK: number;
  /** Estimated tokens (4 bytes each) the injected memories may take together. */
  readonly recallTokenBudget: number;
  /** How many of the user's latest messages the memories are ranked against. */
  readonly recallContextMessages: number;
  /** Longest query (characters, newest message first) auto-recall ranks against. */
  readonly recallQueryChars: number;
  /** A memory must hold at least this share of the message's words to be injected. */
  readonly recallMinCoverage: number;
  /** When a run has completed, ask the memory model once, in the background, for one lesson to save. */
  readonly autoLearn: boolean;
  /** Facts mined by auto-learn wait on the review list until the user accepts them. */
  readonly reviewMined: boolean;
  /** After each finished turn, save a short note of it (ids starting `auto-`). */
  readonly autoRetain: boolean;
  /** Finished turns one automatic note covers; 1 saves a note after every turn. */
  readonly autoRetainEvery: number;
  /** Most automatic notes kept; the oldest are removed first, never a note saved on purpose. */
  readonly autoRetainMax: number;
  /** At the first finished run after a start, summarize recent past sessions into memories. */
  readonly autoSummarize: boolean;
  /** Most past sessions one start summarizes. */
  readonly autoSummarizeMax: number;
  /** Consolidate this workspace's past sessions into one project summary and add it to each request. */
  readonly projectSummary: boolean;
  /** Estimated tokens (4 bytes each) the project summary may take. */
  readonly projectSummaryBudget: number;
  /** Propose playbook skills from repeated procedures; written unselected, through the approval dock. */
  readonly projectPlaybooks: boolean;
  /** The child role bound to this package in `hostChildWork.roles`; it names the reflection model. */
  readonly reflectRole: string;
  /** Most related memories one reflection reads. */
  readonly reflectMaxMemories: number;
  /** Blend the keyword score with similarity from a local embedding model; keywords stay the fallback. */
  readonly semantic: boolean;
  /** The embeddings endpoint (OpenAI-style `/v1/embeddings`; Ollama and LM Studio serve it). */
  readonly semanticUrl: string;
  readonly semanticModel: string;
  /** Allow `semanticUrl` to name a host other than this machine; memory text is then sent there. */
  readonly semanticAllowRemote: boolean;
  /** Share of the blended relevance that comes from similarity, 0 to 1. */
  readonly semanticWeight: number;
  /** A memory with no shared word still ranks when its similarity reaches this. */
  readonly semanticMinSimilarity: number;
}

export const DEFAULTS: Settings = {
  autoRecall: false,
  scope: "project",
  recallTopK: 3,
  recallTokenBudget: 300,
  recallContextMessages: 1,
  recallQueryChars: 4000,
  recallMinCoverage: 0.25,
  recencyWeight: 0.5,
  recencyHalfLifeDays: 30,
  pinBoost: 0.5,
  autoLearn: false,
  reviewMined: true,
  autoRetain: true,
  autoRetainEvery: 1,
  autoRetainMax: 20,
  autoSummarize: false,
  autoSummarizeMax: 3,
  projectSummary: false,
  projectSummaryBudget: 300,
  projectPlaybooks: false,
  reflectRole: "reflect",
  reflectMaxMemories: 12,
  semantic: false,
  semanticUrl: "http://127.0.0.1:11434/v1/embeddings",
  semanticModel: "nomic-embed-text",
  semanticAllowRemote: false,
  semanticWeight: 0.5,
  semanticMinSimilarity: 0.55,
};

const bad = (what: string): never => {
  throw new Error(`Invalid memory settings: ${what}`);
};
const range = (value: unknown, name: string, min: number, max: number, whole = false): number =>
  typeof value === "number" &&
  Number.isFinite(value) &&
  (!whole || Number.isSafeInteger(value)) &&
  value >= min &&
  value <= max
    ? value
    : bad(`${name} must be ${whole ? "a whole number" : "a number"} from ${min} to ${max}`);

/** `null`/absent means all defaults; anything unknown or out of range is refused, never guessed. */
export function settings(value: unknown): Settings {
  if (value === null || value === undefined) return DEFAULTS;
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!(key in DEFAULTS)) bad(`unknown setting "${key}"`);
  const pick = <K extends keyof Settings>(key: K, read: (v: unknown) => Settings[K]) =>
    input[key] === undefined ? DEFAULTS[key] : read(input[key]);
  return {
    autoRecall: pick("autoRecall", (v) =>
      typeof v === "boolean" ? v : bad("autoRecall must be true or false"),
    ),
    scope: pick("scope", (v) =>
      v === "project" || v === "profile" ? v : bad('scope must be "project" or "profile"'),
    ),
    recallTopK: pick("recallTopK", (v) => range(v, "recallTopK", 1, 8, true)),
    recallTokenBudget: pick("recallTokenBudget", (v) =>
      range(v, "recallTokenBudget", 50, 1800, true),
    ),
    recallContextMessages: pick("recallContextMessages", (v) =>
      range(v, "recallContextMessages", 1, 10, true),
    ),
    recallQueryChars: pick("recallQueryChars", (v) =>
      range(v, "recallQueryChars", 100, 4000, true),
    ),
    recallMinCoverage: pick("recallMinCoverage", (v) => range(v, "recallMinCoverage", 0, 1)),
    recencyWeight: pick("recencyWeight", (v) => range(v, "recencyWeight", 0, 5)),
    recencyHalfLifeDays: pick("recencyHalfLifeDays", (v) =>
      range(v, "recencyHalfLifeDays", 1, 3650),
    ),
    pinBoost: pick("pinBoost", (v) => range(v, "pinBoost", 0, 5)),
    autoLearn: pick("autoLearn", (v) =>
      typeof v === "boolean" ? v : bad("autoLearn must be true or false"),
    ),
    reviewMined: pick("reviewMined", (v) =>
      typeof v === "boolean" ? v : bad("reviewMined must be true or false"),
    ),
    autoRetain: pick("autoRetain", (v) =>
      typeof v === "boolean" ? v : bad("autoRetain must be true or false"),
    ),
    autoRetainEvery: pick("autoRetainEvery", (v) => range(v, "autoRetainEvery", 1, 20, true)),
    autoRetainMax: pick("autoRetainMax", (v) => range(v, "autoRetainMax", 1, 64, true)),
    autoSummarize: pick("autoSummarize", (v) =>
      typeof v === "boolean" ? v : bad("autoSummarize must be true or false"),
    ),
    autoSummarizeMax: pick("autoSummarizeMax", (v) => range(v, "autoSummarizeMax", 1, 8, true)),
    projectSummary: pick("projectSummary", (v) =>
      typeof v === "boolean" ? v : bad("projectSummary must be true or false"),
    ),
    projectSummaryBudget: pick("projectSummaryBudget", (v) =>
      range(v, "projectSummaryBudget", 50, 1800, true),
    ),
    projectPlaybooks: pick("projectPlaybooks", (v) =>
      typeof v === "boolean" ? v : bad("projectPlaybooks must be true or false"),
    ),
    reflectRole: pick("reflectRole", (v) =>
      typeof v === "string" && /^[A-Za-z0-9._-]{1,64}$/u.test(v)
        ? v
        : bad("reflectRole must be a role id"),
    ),
    reflectMaxMemories: pick("reflectMaxMemories", (v) =>
      range(v, "reflectMaxMemories", 2, 24, true),
    ),
    semantic: pick("semantic", (v) =>
      typeof v === "boolean" ? v : bad("semantic must be true or false"),
    ),
    // A cleared text field in the settings form means the default.
    semanticUrl: pick("semanticUrl", (v) => {
      if (v === "") return DEFAULTS.semanticUrl;
      try {
        const url = typeof v === "string" ? new URL(v) : undefined;
        if (
          url &&
          (url.protocol === "http:" || url.protocol === "https:") &&
          (v as string).length <= 512
        )
          return v as string;
      } catch {
        // falls through to the refusal below
      }
      return bad("semanticUrl must be an http or https URL");
    }),
    semanticModel: pick("semanticModel", (v) =>
      v === ""
        ? DEFAULTS.semanticModel
        : typeof v === "string" && v.trim().length > 0 && v.length <= 128
          ? v.trim()
          : bad("semanticModel must name a model"),
    ),
    semanticAllowRemote: pick("semanticAllowRemote", (v) =>
      typeof v === "boolean" ? v : bad("semanticAllowRemote must be true or false"),
    ),
    semanticWeight: pick("semanticWeight", (v) => range(v, "semanticWeight", 0, 1)),
    semanticMinSimilarity: pick("semanticMinSimilarity", (v) =>
      range(v, "semanticMinSimilarity", 0, 1),
    ),
  };
}
