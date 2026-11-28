import type { Configuration } from "./config.ts";
import { sourceOf, type Locale, type Project, type Slot } from "./discover.ts";
import { mismatch, placeholders } from "./placeholders.ts";
import { wildcard, type Usage } from "./usage.ts";

export interface Missing {
  /** The key (a plural family by its base key). */
  readonly key: string;
  /** The source keys to add. */
  readonly keys: readonly string[];
  readonly text: string;
}
export interface Mismatched {
  readonly key: string;
  readonly source: string;
  readonly target: string;
  readonly missing: readonly string[];
  readonly unexpected: readonly string[];
}
export interface LocaleReport {
  readonly code: string;
  readonly name: string;
  readonly files: readonly string[];
  readonly total: number;
  readonly done: number;
  /** Whole percent; 100 only when nothing is missing. */
  readonly percent: number;
  readonly missing: readonly Missing[];
  readonly extra: readonly { key: string; text: string }[];
  readonly placeholders: readonly Mismatched[];
}
export interface Report {
  readonly source: Locale | undefined;
  readonly sourceKeys: number;
  readonly locales: readonly LocaleReport[];
  readonly unused: readonly { key: string; text: string }[];
  readonly undefinedKeys: readonly { key: string; path: string; line: number }[];
  readonly codeFiles: number;
  readonly problems: readonly string[];
}

const CATEGORIES = ["zero", "one", "two", "few", "many", "other"];
const SUFFIXED = /^(.*)_(?:zero|one|two|few|many|other|plural)$/u;
const DOTTED = /^(.*)\.(\w+)$/u;

/** Keys grouped by what they translate: plural forms (`items_one`, `items_other`, `items.one`) are one. */
export function groupKeys(keys: Iterable<string>, config: Configuration): Map<string, string[]> {
  const list = [...keys];
  const out = new Map<string, string[]>();
  const add = (group: string, key: string) => out.set(group, [...(out.get(group) ?? []), key]);
  if (!config.pluralSuffixes) {
    for (const key of list) add(key, key);
    return out;
  }
  const children = new Map<string, string[]>();
  for (const key of list) {
    const match = DOTTED.exec(key);
    if (match)
      children.set(match[1] ?? "", [...(children.get(match[1] ?? "") ?? []), match[2] ?? ""]);
  }
  // `items.one` and `items.other` are a family only when every child of `items` is a plural form.
  const families = new Set(
    [...children]
      .filter(
        ([, names]) => names.includes("other") && names.every((name) => CATEGORIES.includes(name)),
      )
      .map(([parent]) => parent),
  );
  for (const key of list) {
    const dotted = DOTTED.exec(key);
    add(
      SUFFIXED.exec(key)?.[1] ??
        (dotted && families.has(dotted[1] ?? "") ? (dotted[1] ?? key) : key),
      key,
    );
  }
  return out;
}

/** What a slot says in the source language. */
const textOf = (slot: Slot) =>
  slot.entry.value !== "" ? slot.entry.value : (slot.entry.origin ?? "");

const present = (slot: Slot | undefined, config: Configuration) =>
  slot !== undefined &&
  (!config.emptyIsMissing || slot.entry.value !== "") &&
  !(config.fuzzyIsMissing && slot.entry.fuzzy === true);

/** The key and what is left after each `.` or `:`: `common:a.b` is also `a.b` and `b`. */
function candidates(key: string): string[] {
  const out = [key];
  for (let at = 0; at < key.length; at++)
    if (key[at] === "." || key[at] === ":") out.push(key.slice(at + 1));
  return out;
}

function compareLocale(
  source: Locale,
  groups: Map<string, string[]>,
  locale: Locale,
  config: Configuration,
): LocaleReport {
  const own = groupKeys(locale.slots.keys(), config);
  const missing: Missing[] = [];
  let done = 0;
  for (const [group, keys] of groups) {
    const have = (own.get(group) ?? []).some((key) => present(locale.slots.get(key), config));
    if (have) done++;
    else
      missing.push({
        key: group,
        keys,
        text: textOf(source.slots.get(keys[0] ?? "") as Slot),
      });
  }
  const extra = config.checkExtra
    ? [...own]
        .filter(([group]) => !groups.has(group))
        .map(([key, keys]) => ({ key, text: locale.slots.get(keys[0] ?? "")?.entry.value ?? "" }))
    : [];
  const mismatched: Mismatched[] = [];
  if (config.checkPlaceholders)
    for (const [key, slot] of locale.slots) {
      const from = source.slots.get(key);
      if (!from || !present(slot, config)) continue;
      const wanted = placeholders(textOf(from));
      const got = placeholders(slot.entry.value);
      const diff = mismatch(wanted, got);
      if (diff.missing.length > 0 || diff.unexpected.length > 0)
        mismatched.push({
          key,
          source: wanted.join(" "),
          target: got.join(" "),
          missing: diff.missing,
          unexpected: diff.unexpected,
        });
    }
  const total = groups.size;
  return {
    code: locale.code,
    name: locale.name,
    files: locale.files.map((file) => file.path),
    total,
    done,
    percent: total === 0 || done === total ? 100 : Math.floor((done * 100) / total),
    missing,
    extra,
    placeholders: mismatched,
  };
}

export function analyze(project: Project, usage: Usage | undefined, config: Configuration): Report {
  const source = sourceOf(project, config);
  const problems = [...project.problems];
  if (!source) {
    if (project.locales.size > 0)
      problems.push(`No files for the source locale ${config.sourceLocale}: set sourceLocale.`);
    return {
      source,
      sourceKeys: 0,
      locales: [],
      unused: [],
      undefinedKeys: [],
      codeFiles: usage?.files ?? 0,
      problems,
    };
  }
  const groups = groupKeys(source.slots.keys(), config);
  const locales = [...project.locales.values()]
    .filter((locale) => locale.code !== source.code)
    .toSorted((a, b) => (a.code < b.code ? -1 : 1))
    .map((locale) => compareLocale(source, groups, locale, config));
  const ignored = (key: string) => config.ignoreKeys.some((pattern) => wildcard(pattern, key));
  const unused: { key: string; text: string }[] = [];
  const undefinedKeys: { key: string; path: string; line: number }[] = [];
  if (usage && usage.files > 0) {
    const stems = [...usage.prefixes.keys()];
    if (config.checkUnused)
      for (const [group, keys] of groups) {
        if (ignored(group)) continue;
        const names = [
          group,
          ...keys,
          ...keys.map((key) => source.slots.get(key)?.entry.origin ?? ""),
        ];
        const used = names.some(
          (name) =>
            name !== "" &&
            candidates(name).some(
              (item) => usage.keys.has(item) || stems.some((stem) => item.startsWith(stem)),
            ),
        );
        if (!used)
          unused.push({ key: group, text: textOf(source.slots.get(keys[0] ?? "") as Slot) });
      }
    if (config.checkUndefined) {
      const known = new Set<string>();
      for (const [group, keys] of groups)
        for (const name of [
          group,
          ...keys,
          ...keys.map((key) => source.slots.get(key)?.entry.origin ?? ""),
        ])
          for (const item of candidates(name)) known.add(item);
      for (const [key, use] of usage.keys)
        if (!known.has(key) && !ignored(key)) undefinedKeys.push({ key, ...use });
    }
  }
  return {
    source,
    sourceKeys: groups.size,
    locales,
    unused,
    undefinedKeys: undefinedKeys.toSorted((a, b) => (a.key < b.key ? -1 : 1)),
    codeFiles: usage?.files ?? 0,
    problems,
  };
}
