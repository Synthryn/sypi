import { applyHashline, hashlineView } from "./hashline.ts";
import type { EditOutcome } from "./lines.ts";
import { applyPatch } from "./patch.ts";
import { applySearchReplace } from "./search.ts";

export { hashlineView } from "./hashline.ts";
export { editToolDescription } from "./descriptions.ts";

/** `whole` sends the complete new file; the others send a change the runtime applies and checks. */
export const EDIT_FORMATS = ["whole", "patch", "hashline", "replace"] as const;
export type EditFormat = (typeof EDIT_FORMATS)[number];

const isEditFormat = (value: unknown): value is EditFormat =>
  typeof value === "string" && (EDIT_FORMATS as readonly string[]).includes(value);

export function applyEdit(format: EditFormat, text: string, payload: string): EditOutcome {
  switch (format) {
    case "patch":
      return applyPatch(text, payload);
    case "hashline":
      return applyHashline(text, payload);
    case "replace":
      return applySearchReplace(text, payload);
    default:
      return { ok: true, text: payload };
  }
}

/** What the model reads for a file: numbered and hashed lines under `hashline`, the plain text otherwise. */
export const modelFileView = (format: EditFormat, text: string): string =>
  format === "hashline" ? hashlineView(text) : text;

/**
 * Format by model family when neither the user nor the profile chose: line-anchored edits for
 * models that follow exact formats, search/replace for smaller open models, diffs for the GPT line.
 * Entries are case-insensitive substrings of the model id; the longest match wins.
 */
export const DEFAULT_MODEL_FORMATS: Readonly<Record<string, EditFormat>> = {
  claude: "hashline",
  gemini: "hashline",
  grok: "hashline",
  gpt: "patch",
  codex: "patch",
  kimi: "replace",
  minimax: "replace",
  deepseek: "replace",
  qwen: "replace",
  glm: "replace",
  mimo: "replace",
  stepfun: "replace",
  llama: "replace",
};
/** A model the table does not know gets the format any model can follow: the whole new file. */
const FALLBACK_EDIT_FORMAT: EditFormat = "whole";

/** The user's choices: a format per profile id and per model-id substring. */
export interface EditFormatPolicy {
  readonly profiles: Readonly<Record<string, EditFormat>>;
  readonly models: Readonly<Record<string, EditFormat>>;
  /** Numbers the lines of a read under formats that do not anchor them already (display only). */
  readonly readLineNumbers: boolean;
}

function longestMatch(
  table: Readonly<Record<string, EditFormat>>,
  model: string,
): EditFormat | undefined {
  const id = model.toLowerCase();
  let best: { length: number; format: EditFormat } | undefined;
  for (const [pattern, format] of Object.entries(table)) {
    const needle = pattern.toLowerCase();
    if (needle !== "" && id.includes(needle) && (!best || needle.length > best.length)) {
      best = { length: needle.length, format };
    }
  }
  return best?.format;
}

/** A model override beats a profile override, which beats the built-in table. */
export function resolveEditFormat(input: {
  readonly model: string;
  readonly profileId: string;
  readonly policy?: EditFormatPolicy | undefined;
}): EditFormat {
  return (
    longestMatch(input.policy?.models ?? {}, input.model) ??
    input.policy?.profiles[input.profileId] ??
    longestMatch(DEFAULT_MODEL_FORMATS, input.model) ??
    FALLBACK_EDIT_FORMAT
  );
}

/** The format each running turn uses, set when the turn starts and read by that turn's file tools. */
const runFormats = new Map<string, EditFormat>();
const numberedRuns = new Set<string>();
export const setRunEditFormat = (runId: string, format: EditFormat, numbered = false): void => {
  runFormats.set(runId, format);
  if (numbered) numberedRuns.add(runId);
  else numberedRuns.delete(runId);
};
export const clearRunEditFormat = (runId: string): void => {
  runFormats.delete(runId);
  numberedRuns.delete(runId);
};
export const runEditFormat = (runId: string): EditFormat => runFormats.get(runId) ?? "whole";

/** `modelFileView` for a running turn: its format, plus line numbers when the user asked for them. */
export function runFileView(runId: string, text: string): string {
  const format = runEditFormat(runId);
  if (format === "hashline" || !numberedRuns.has(runId)) return modelFileView(format, text);
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return `${lines.map((line, index) => `${index + 1}\t${line}`).join("\n")}${text.endsWith("\n") ? "\n" : ""}`;
}

/** Reads a policy pushed by the client; refuses anything that is not a map of known formats. */
export function parseEditFormatPolicy(value: unknown): EditFormatPolicy | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("invalid edit format policy");
  const record = value as Record<string, unknown>;
  const table = (key: string): Record<string, EditFormat> => {
    const entries = record[key];
    if (typeof entries !== "object" || entries === null || Array.isArray(entries))
      throw new TypeError("invalid edit format policy");
    const out: Record<string, EditFormat> = {};
    for (const [name, format] of Object.entries(entries)) {
      if (!isEditFormat(format) || name.length > 256)
        throw new TypeError("invalid edit format policy");
      out[name] = format;
    }
    return out;
  };
  const flag = record["readLineNumbers"];
  if (
    Object.keys(record).some(
      (key) => key !== "profiles" && key !== "models" && key !== "readLineNumbers",
    ) ||
    (flag !== undefined && typeof flag !== "boolean")
  )
    throw new TypeError("invalid edit format policy");
  return { profiles: table("profiles"), models: table("models"), readLineNumbers: flag === true };
}
