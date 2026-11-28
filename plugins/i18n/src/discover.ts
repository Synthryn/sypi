import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { globOf, readText } from "./files.ts";
import { FORMATS, parseLocale, type Entry, type Format } from "./parse.ts";

/** Where a file's locale sits in its path; `\0` marks the spot in a template. */
export const SLOT = "\0";
const NAMES = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });

/** `pt_br`, `PT-br` and `pt-BR` are one locale; a code that names no language is none. */
export function normalize(code: string): string | undefined {
  const dashed = code.replaceAll("_", "-");
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/u.test(dashed)) return undefined;
  try {
    const canonical = Intl.getCanonicalLocales(dashed)[0];
    return canonical !== undefined && NAMES.of(canonical.split("-")[0] ?? "") !== undefined
      ? canonical
      : undefined;
  } catch {
    return undefined;
  }
}

export function localeName(code: string): string {
  try {
    return NAMES.of(code) ?? code;
  } catch {
    return code;
  }
}

export interface Described {
  /** Undefined when only the file's own content can tell (a YAML root key). */
  readonly locale: string | undefined;
  /** For one file per namespace (`locales/en/common.json`): the namespace, prefixed to its keys. */
  readonly namespace: string | undefined;
  /** The path with the locale replaced by SLOT: the same file of every locale shares it. */
  readonly template: string;
  readonly format: Format;
}

const replaceAt = (parts: readonly string[], index: number, name: string) =>
  parts.map((part, at) => (at === index ? name : part)).join("/");

/** The locale a locale-file path names, by the layouts i18next, next-intl, vue-i18n, Rails and gettext use. */
export function describe(
  path: string,
  config: Configuration,
  /** Every file of the project: a bare `messages.properties` is the source locale only beside `messages_fr.properties`. */
  all: Iterable<string> = [],
): Described | undefined {
  const parts = path.split("/");
  const file = parts.at(-1) ?? "";
  const dot = file.lastIndexOf(".");
  const ext = file.slice(dot + 1).toLowerCase();
  const format = dot > 0 ? FORMATS[ext] : undefined;
  if (!format) return undefined;
  const stem = file.slice(0, dot);
  const dirs = parts.slice(0, -1);
  const rootAt = dirs.findIndex((dir) =>
    config.localeDirs.some((name) => name.toLowerCase() === dir.toLowerCase()),
  );
  const extra = config.extraFiles.some((glob) => globOf(glob).test(path));
  if (rootAt < 0 && !extra && format !== "po" && format !== "properties") return undefined;
  const named = (locale: string, name: string, namespace?: string): Described => ({
    locale,
    namespace,
    template: [...dirs, `${name}.${file.slice(dot + 1)}`].join("/"),
    format,
  });
  const whole = normalize(stem);
  if (whole) return named(whole, SLOT);
  const pieces = stem.split(".");
  for (const at of pieces.length > 1 ? [pieces.length - 1, 0] : []) {
    const locale = normalize(pieces[at] ?? "");
    if (locale) return named(locale, pieces.map((piece, i) => (i === at ? SLOT : piece)).join("."));
  }
  const words = stem.split("_");
  for (let size = Math.min(2, words.length - 1); size >= 1; size--) {
    const locale = normalize(words.slice(-size).join("_"));
    if (locale) return named(locale, `${words.slice(0, -size).join("_")}_${SLOT}`);
  }
  if (format === "properties") {
    const sibling = `${[...dirs, stem].join("/")}_`;
    for (const other of all)
      if (other.startsWith(sibling) && describe(other, config)?.locale !== undefined)
        return named(normalize(config.sourceLocale) ?? config.sourceLocale, `${stem}_${SLOT}`);
  }
  for (let at = dirs.length - 1; at > Math.max(rootAt, -1); at--) {
    const locale = normalize(dirs[at] ?? "");
    if (locale)
      return {
        locale,
        namespace: format === "po" ? undefined : stem,
        template: replaceAt(parts, at, SLOT),
        format,
      };
  }
  if (ext === "pot")
    return {
      locale: normalize(config.sourceLocale) ?? config.sourceLocale,
      namespace: undefined,
      template: path,
      format,
    };
  // A YAML file whose own top-level key is the locale.
  return format === "yaml" && (rootAt >= 0 || extra)
    ? { locale: undefined, namespace: undefined, template: path, format }
    : undefined;
}

/** The path a template has for another locale. */
export const templated = (template: string, code: string) => template.replace(SLOT, code);

export interface LocaleFile {
  readonly path: string;
  readonly format: Format;
  readonly template: string;
  readonly namespace: string | undefined;
  readonly text: string;
  /** How many plural forms a .po file declares. */
  readonly plurals: number | undefined;
  /** A YAML file's top-level locale key (Rails), which its keys do not repeat. */
  readonly root: string | undefined;
}

export interface Loaded {
  readonly locale: string;
  readonly file: LocaleFile;
  readonly entries: readonly Entry[];
  readonly problems: readonly string[];
}

/** Reads and parses one locale file; undefined when it is no locale file after all. */
export function load(
  workspace: string,
  path: string,
  config: Configuration,
  all: Iterable<string>,
): Loaded | undefined | string {
  const described = describe(path, config, all);
  if (!described) return undefined;
  let text: string | undefined;
  try {
    text = readText(join(workspace, path), config.maxFileKiB * 1024 + 1);
  } catch {
    return `${path}: could not be read`;
  }
  if (text === undefined) return undefined;
  if (Buffer.byteLength(text) > config.maxFileKiB * 1024)
    return `${path}: larger than ${config.maxFileKiB} KiB, skipped (raise maxFileKiB)`;
  const parsed = parseLocale(described.format, text, (name) => normalize(name) !== undefined);
  const locale = parsed.root !== undefined ? normalize(parsed.root) : described.locale;
  if (locale === undefined) return undefined;
  const prefix = described.namespace === undefined ? "" : `${described.namespace}:`;
  return {
    locale,
    file: {
      path,
      format: described.format,
      template: described.template,
      namespace: described.namespace,
      text,
      plurals: parsed.plurals,
      root: parsed.root,
    },
    entries:
      prefix === ""
        ? parsed.entries
        : parsed.entries.map((entry) => ({ ...entry, key: `${prefix}${entry.key}` })),
    problems: parsed.problems.map((problem) => `${path}: ${problem}`),
  };
}

export interface Slot {
  readonly entry: Entry;
  readonly file: LocaleFile;
}
export interface Locale {
  readonly code: string;
  readonly name: string;
  readonly files: LocaleFile[];
  readonly slots: Map<string, Slot>;
}
export interface Project {
  readonly locales: Map<string, Locale>;
  readonly problems: string[];
  readonly capped: boolean;
}

/** Groups loaded files by locale; each key keeps the first file that defines it. */
export function assemble(loaded: readonly Loaded[], config: Configuration): Project {
  const locales = new Map<string, Locale>();
  const problems: string[] = [];
  let capped = false;
  for (const item of loaded) {
    let locale = locales.get(item.locale);
    if (!locale) {
      locale = { code: item.locale, name: localeName(item.locale), files: [], slots: new Map() };
      locales.set(item.locale, locale);
    }
    locale.files.push(item.file);
    problems.push(...item.problems);
    for (const entry of item.entries) {
      if (locale.slots.size >= config.maxKeys) capped = true;
      else if (!locale.slots.has(entry.key))
        locale.slots.set(entry.key, { entry, file: item.file });
    }
  }
  return { locales, problems, capped };
}

/**
 * The locale the others are measured against. A gettext project often has no file for it: the
 * messages' own text is the source, so the union of the other locales' message ids stands in.
 */
export function sourceOf(project: Project, config: Configuration): Locale | undefined {
  const code = normalize(config.sourceLocale) ?? config.sourceLocale;
  const found = project.locales.get(code);
  if (found) return found;
  const gettext = [...project.locales.values()].filter((locale) =>
    locale.files.some((file) => file.format === "po"),
  );
  if (gettext.length === 0) return undefined;
  const slots = new Map<string, Slot>();
  for (const locale of gettext)
    for (const [key, slot] of locale.slots)
      if (!slots.has(key))
        slots.set(key, {
          entry: { ...slot.entry, value: "", origin: slot.entry.origin ?? key },
          file: slot.file,
        });
  return { code, name: localeName(code), files: [], slots };
}
