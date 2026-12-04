import type { GeneratedKinds } from "../managed-files/generated.ts";
import { applyHashline, hashlineView } from "./hashline.ts";
import type { EditOptions, EditOutcome } from "./lines.ts";
import { applyPatch } from "./patch.ts";
import { applyPatchSetBody } from "./patchset.ts";
import { applySearchReplace } from "./search.ts";

export { hashlineView } from "./hashline.ts";
export { editToolDescription } from "./descriptions.ts";
export type { EditOptions } from "./lines.ts";

/**
 * `whole` sends the complete new file; the others send a change the runtime applies and checks.
 * `patchset` is a patch envelope naming several files to add, update or delete in one call.
 */
export const EDIT_FORMATS = ["whole", "patch", "hashline", "replace", "patchset"] as const;
export type EditFormat = (typeof EDIT_FORMATS)[number];

const isEditFormat = (value: unknown): value is EditFormat =>
  typeof value === "string" && (EDIT_FORMATS as readonly string[]).includes(value);

/** Applies a payload to one file's text. Under `patchset` the payload is one file's hunks; the envelope is split by `parsePatchSet`. */
export function applyEdit(
  format: EditFormat,
  text: string,
  payload: string,
  options: EditOptions = {},
): EditOutcome {
  switch (format) {
    case "patch":
      return applyPatch(text, payload, options);
    case "patchset":
      return applyPatchSetBody(text, payload, options);
    case "hashline":
      return applyHashline(text, payload);
    case "replace":
      return applySearchReplace(text, payload, options);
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

/** What a run's edits and writes check beyond the format. */
export interface EditGuards {
  /** Share (0 to 1) of an edit's lines that must match ignoring whitespace; null: exact matching only. */
  readonly fuzzy: number | null;
  /** Generated files (lock files, files with a generator header) flagged to the model; a blocked kind wins over a flagged one. */
  readonly generatedNudge: GeneratedKinds;
  /** Generated files refused outright. */
  readonly generatedBlock: GeneratedKinds;
  /** A patch or replace edit is refused for lines not read this session or changed since. */
  readonly requireRead: boolean;
}

const isGeneratedKinds = (value: unknown): value is GeneratedKinds =>
  value === "none" || value === "lockfiles" || value === "headers" || value === "both";

const NO_GUARDS: EditGuards = {
  fuzzy: null,
  generatedNudge: "none",
  generatedBlock: "none",
  requireRead: false,
};

/** The user's choices: a format per profile id and per model-id substring, and which formats are on. */
export interface EditFormatPolicy extends EditGuards {
  readonly profiles: Readonly<Record<string, EditFormat>>;
  readonly models: Readonly<Record<string, EditFormat>>;
  /** Formats a model may be given; a choice outside the list falls back to the first one that is on. */
  readonly enabled: readonly EditFormat[];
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

/** A model override beats a profile override, which beats the built-in table; the result is always an enabled format. */
export function resolveEditFormat(input: {
  readonly model: string;
  readonly profileId: string;
  readonly policy?: EditFormatPolicy | undefined;
}): EditFormat {
  const chosen =
    longestMatch(input.policy?.models ?? {}, input.model) ??
    input.policy?.profiles[input.profileId] ??
    longestMatch(DEFAULT_MODEL_FORMATS, input.model) ??
    FALLBACK_EDIT_FORMAT;
  const enabled = input.policy?.enabled;
  if (enabled === undefined || enabled.includes(chosen)) return chosen;
  return enabled.includes(FALLBACK_EDIT_FORMAT) ? FALLBACK_EDIT_FORMAT : (enabled[0] ?? chosen);
}

/** The format each running turn uses, set when the turn starts and read by that turn's file tools. */
const runFormats = new Map<string, EditFormat>();
const numberedRuns = new Set<string>();
const runGuards = new Map<string, EditGuards>();
export const setRunEditFormat = (
  runId: string,
  format: EditFormat,
  numbered = false,
  guards: EditGuards = NO_GUARDS,
): void => {
  runFormats.set(runId, format);
  runGuards.set(runId, {
    fuzzy: guards.fuzzy,
    generatedNudge: guards.generatedNudge,
    generatedBlock: guards.generatedBlock,
    requireRead: guards.requireRead,
  });
  if (numbered) numberedRuns.add(runId);
  else numberedRuns.delete(runId);
};
export const clearRunEditFormat = (runId: string): void => {
  runFormats.delete(runId);
  numberedRuns.delete(runId);
  runGuards.delete(runId);
};
export const runEditFormat = (runId: string): EditFormat => runFormats.get(runId) ?? "whole";
export const runEditGuards = (runId: string): EditGuards => runGuards.get(runId) ?? NO_GUARDS;
/** The matching latitude a run's edits get. */
export const runEditOptions = (runId: string): EditOptions => {
  const { fuzzy } = runEditGuards(runId);
  return fuzzy === null ? {} : { fuzzy: { threshold: fuzzy } };
};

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
  const enabled = record["enabled"];
  const fuzzy = record["fuzzy"];
  const nudge = record["generatedNudge"];
  const block = record["generatedBlock"];
  const requireRead = record["requireRead"];
  const flag = record["readLineNumbers"];
  if (
    Object.keys(record).some(
      (key) =>
        key !== "profiles" &&
        key !== "models" &&
        key !== "readLineNumbers" &&
        key !== "enabled" &&
        key !== "fuzzy" &&
        key !== "generatedNudge" &&
        key !== "generatedBlock" &&
        key !== "requireRead",
    ) ||
    (flag !== undefined && typeof flag !== "boolean") ||
    (requireRead !== undefined && typeof requireRead !== "boolean") ||
    (enabled !== undefined &&
      (!Array.isArray(enabled) || enabled.length === 0 || !enabled.every(isEditFormat))) ||
    (fuzzy !== undefined &&
      fuzzy !== null &&
      (typeof fuzzy !== "number" || !(fuzzy > 0) || fuzzy > 1)) ||
    (nudge !== undefined && !isGeneratedKinds(nudge)) ||
    (block !== undefined && !isGeneratedKinds(block))
  )
    throw new TypeError("invalid edit format policy");
  return {
    profiles: table("profiles"),
    models: table("models"),
    readLineNumbers: flag === true,
    enabled: (enabled as readonly EditFormat[] | undefined) ?? EDIT_FORMATS,
    fuzzy: fuzzy ?? null,
    generatedNudge: nudge ?? "none",
    generatedBlock: block ?? "none",
    requireRead: requireRead === true,
  };
}
