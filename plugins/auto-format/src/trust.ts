import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Which configuration can make a detected formatter load code from the project. Judged from the
 * parsed value against a list of keys known to be plain data, never by searching the text: an
 * escaped key or a string naming a module reads differently to the formatter than to a regex.
 */

const PLAIN_STYLE = [
  "$schema",
  "arrowParens",
  "bracketSameLine",
  "bracketSpacing",
  "embeddedLanguageFormatting",
  "endOfLine",
  "experimentalOperatorPosition",
  "htmlWhitespaceSensitivity",
  "jsxSingleQuote",
  "objectWrap",
  "printWidth",
  "proseWrap",
  "quoteProps",
  "semi",
  "singleAttributePerLine",
  "singleQuote",
  "tabWidth",
  "trailingComma",
  "useTabs",
  "vueIndentScriptAndStyle",
];
const PRETTIER_KEYS = new Set([
  ...PLAIN_STYLE,
  "checkIgnorePragma",
  "experimentalTernaries",
  "insertPragma",
  "jsxBracketSameLine",
  "rangeEnd",
  "rangeStart",
  "requirePragma",
]);
// Not `overrides`, `sortTailwindcss` (loads a Tailwind config), `svelte` or `astro`.
const OXFMT_KEYS = new Set([
  ...PLAIN_STYLE,
  "associations",
  "ignorePatterns",
  "insertFinalNewline",
  "jsdoc",
  "sortImports",
  "sortPackageJson",
]);

const SCRIPT = ["js", "cjs", "mjs", "ts", "cts", "mts"];
const PRETTIER_DATA = [".prettierrc", ".prettierrc.json", ".prettierrc.json5"];
export const PRETTIER_RC = [
  ...PRETTIER_DATA,
  ...["yaml", "yml", "toml", ...SCRIPT].map((ext) => `.prettierrc.${ext}`),
  ...SCRIPT.map((ext) => `prettier.config.${ext}`),
];
const OXFMT_DATA = [".oxfmtrc.json", ".oxfmtrc.jsonc"];
const OXFMT_SCRIPTS = SCRIPT.map((ext) => `oxfmt.config.${ext}`);

const read = (path: string): string => readFileSync(path, "utf8").replace(/^\uFEFF/u, "");

/** Comments and trailing commas removed, strings left alone. */
const fromJsonc = (text: string): string =>
  text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, "$1")
    .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/gu, "$1");

/** The parsed file, or undefined when it cannot be read and parsed. An empty file is `{}`. */
function parsed(path: string, jsonc = false): unknown {
  try {
    const text = read(path);
    if (text.trim() === "") return {};
    return JSON.parse(jsonc ? fromJsonc(text) : text) as unknown;
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why one data configuration is not plain settings, if it is not. */
function refused(path: string, name: string, keys: ReadonlySet<string>): string | undefined {
  const value = parsed(path, name.endsWith(".jsonc"));
  if (value === undefined) return `${name} could not be parsed as JSON`;
  if (!isObject(value)) return `${name} is not an object, so it can name code to load`;
  for (const [key, setting] of Object.entries(value)) {
    if (!keys.has(key)) return `${name} sets ${JSON.stringify(key.slice(0, 40))}`;
    // A style value is never a path; `$schema` is a link the formatter does not load.
    if (key !== "$schema" && typeof setting === "string" && /[/\\]/u.test(setting))
      return `${name} points ${JSON.stringify(key)} at a file or package`;
  }
  return undefined;
}

function prettierRisk(dir: string): string | undefined {
  for (const name of PRETTIER_RC) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    if (!PRETTIER_DATA.includes(name)) return `${name} is not a JSON configuration`;
    const why = refused(path, name, PRETTIER_KEYS);
    if (why !== undefined) return why;
  }
  if (existsSync(join(dir, "package.yaml"))) return "package.yaml may configure Prettier";
  const manifest = join(dir, "package.json");
  if (!existsSync(manifest)) return undefined;
  const value = parsed(manifest);
  if (value === undefined) return "package.json could not be parsed";
  return isObject(value) && "prettier" in value ? "package.json sets prettier" : undefined;
}

function oxfmtRisk(dir: string): string | undefined {
  const script = OXFMT_SCRIPTS.find((name) => existsSync(join(dir, name)));
  if (script !== undefined) return `${script} is a script`;
  for (const name of OXFMT_DATA) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    const why = refused(path, name, OXFMT_KEYS);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** A toolchain file that names a folder makes rustup run the `rustfmt` found in it. */
function rustfmtRisk(dir: string): string | undefined {
  for (const name of ["rust-toolchain.toml", "rust-toolchain"]) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    let text: string;
    try {
      text = read(path);
    } catch {
      return `${name} could not be read`;
    }
    // shortcut: no TOML parser here, so any `path` word, escape or slash outside a comment refuses.
    if (/\bpath\b|\\|^[^#\n]*\//mu.test(text)) return `${name} may name a toolchain folder`;
  }
  return undefined;
}

const RISKS: Readonly<Record<string, (dir: string) => string | undefined>> = {
  prettier: prettierRisk,
  oxfmt: oxfmtRisk,
  rustfmt: rustfmtRisk,
};

/**
 * Why `tool` must not be started on a project that is not trusted. Every folder from the file to the
 * root is looked at, because a formatter may pass over the nearest configuration and read a higher one.
 */
export function projectCodeRisk(tool: string, dirs: readonly string[]): string | undefined {
  const risk = RISKS[tool];
  if (risk === undefined) return undefined;
  for (const dir of dirs) {
    const why = risk(dir);
    if (why !== undefined) return why;
  }
  return undefined;
}
