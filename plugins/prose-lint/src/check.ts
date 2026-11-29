import { DEFAULT_DICTIONARY, DEFAULT_GLOSSARY, type Configuration, type Rule } from "./config.ts";
import { kindOf, lint, mask, type Finding, type Options } from "./lint.ts";
import { ProseError } from "./host.ts";
import { readSample } from "./sample.ts";

export interface Resources {
  readonly glossary: ReadonlyMap<string, string>;
  readonly dictionary: ReadonlySet<string>;
  readonly notes: readonly string[];
}
export interface Checked {
  readonly label: string;
  readonly words: number;
  /** Up to `maxFindings` of them, by position. */
  readonly findings: readonly Finding[];
  readonly total: number;
  readonly truncated: boolean;
  readonly counts: { readonly error: number; readonly warning: number; readonly info: number };
  readonly notes: readonly string[];
}

const TERMS = 2000;
const normal = (term: string) => term.replace(/\s+/gu, " ").trim().toLowerCase();

/** The glossary and dictionary files of the workspace, read only for the rules that use them. */
export function loadResources(workspace: string, config: Configuration): Resources {
  const notes: string[] = [];
  const glossary = new Map<string, string>();
  const dictionary = new Set<string>();
  /** A file at the default path is optional: only one the person named has to exist. */
  const read = (path: string, what: string, fallback: string) => {
    try {
      const file = readSample(workspace, path, 262_144);
      if (file.truncated) notes.push(`${path}: only the first 256 KiB of the ${what} are read.`);
      return file.text;
    } catch (error) {
      if (!(error instanceof ProseError)) throw error;
      if (path !== fallback)
        notes.push(`${error.message} The ${what} is skipped (setting ${what}Path).`);
      return undefined;
    }
  };
  if (config.rules.includes("terminology") && config.glossaryPath !== "") {
    const text = read(config.glossaryPath, "glossary", DEFAULT_GLOSSARY);
    if (text !== undefined)
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("expected an object");
        for (const [use, avoid] of Object.entries(parsed)) {
          const list = typeof avoid === "string" ? [avoid] : avoid;
          if (!Array.isArray(list) || list.some((item) => typeof item !== "string"))
            throw new Error(`“${use}” needs a list of avoided terms`);
          for (const term of list as string[])
            if (normal(term) !== "" && normal(term) !== normal(use) && glossary.size < TERMS)
              glossary.set(normal(term), use.trim());
        }
      } catch (error) {
        glossary.clear();
        notes.push(
          `${config.glossaryPath} is not a usable glossary (${(error as Error).message}); the glossary is skipped.`,
        );
      }
  }
  if (config.rules.includes("spelling") && config.dictionaryPath !== "") {
    const text = read(config.dictionaryPath, "dictionary", DEFAULT_DICTIONARY);
    if (text !== undefined)
      for (const line of text.split(/\r?\n/u)) {
        const word = line.replace(/#.*$/u, "").trim().toLowerCase();
        if (word !== "" && dictionary.size < 20_000) dictionary.add(word);
      }
  }
  return { glossary, dictionary, notes };
}

/** Checks `text` with the settings' rules, narrowed to `only` when given. */
export function check(
  text: string,
  label: string,
  config: Configuration,
  resources: Resources,
  only?: readonly Rule[],
): Checked {
  const rules = new Set(config.rules.filter((rule) => only === undefined || only.includes(rule)));
  const notes = [...resources.notes];
  for (const rule of only ?? [])
    if (!rules.has(rule)) notes.push(`The ${rule} rule is switched off in the settings (rules).`);
  const kind = kindOf(label);
  const options: Options = {
    rules,
    sentenceWords: config.sentenceWords,
    glossary: resources.glossary,
    dictionary: resources.dictionary,
    extraWeaselWords: config.extraWeaselWords,
  };
  const { findings, words } = lint(text, mask(text, kind, label), options);
  const counts = { error: 0, warning: 0, info: 0 };
  for (const finding of findings) counts[finding.severity]++;
  return {
    label,
    words,
    findings: findings.slice(0, config.maxFindings),
    total: findings.length,
    truncated: findings.length > config.maxFindings,
    counts,
    notes,
  };
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export const summaryOf = (checked: Checked) =>
  checked.total === 0
    ? `${checked.label}: no findings in ${plural(checked.words, "word")}.`
    : `${checked.label}: ${plural(checked.total, "finding")} (${checked.counts.error} errors, ${checked.counts.warning} warnings, ${checked.counts.info} notes) in ${plural(checked.words, "word")}.`;

export const ICON = { error: "✖", warning: "▲", info: "ℹ" } as const;

/** What a person copies: a plain-text report. */
export function reportOf(checked: Checked): string {
  const rows = checked.findings.map(
    (f) =>
      `${ICON[f.severity]} ${checked.label}:${f.line}:${f.column} [${f.rule}] ${f.message}${f.edit ? ` → ${f.edit.text === "" ? "(remove)" : f.edit.text}` : ""}`,
  );
  return [summaryOf(checked), ...rows].join("\n");
}
