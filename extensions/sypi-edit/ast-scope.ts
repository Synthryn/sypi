/**
 * Declared scope of the `ast` edit kind: the parser, the pinned version, the
 * supported languages, and what a parse failure does. Nothing here falls back
 * to text editing - an unparseable file refuses and names the kind that can
 * still edit it, because a silent text fallback corrupts code that only looked
 * structural.
 */

/** Current binary name. `sg` still resolves but warns that it is deprecated. */
export const AST_PARSER_BINARY = "ast-grep";
export const AST_PARSER_LEGACY_BINARY = "sg";

/**
 * Verified release. Older parsers are refused rather than assumed compatible:
 * pattern semantics and the JSON stream shape have both moved between minors.
 */
export const AST_PARSER_MIN_VERSION = "0.45.0";

/** Declared support means a benchmark fixture exists; anything else refuses. */
export const AST_LANGUAGES = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "python",
  "rust",
  "go",
  "java",
  "c",
  "cpp",
] as const;

export type AstLanguage = (typeof AST_LANGUAGES)[number];

export function isAstLanguage(lang: string): lang is AstLanguage {
  return (AST_LANGUAGES as readonly string[]).includes(lang);
}

export function unsupportedLanguageMessage(lang: string): string {
  return (
    `edit: kind:ast does not support ${lang} - supported: ${AST_LANGUAGES.join(", ")}; ` +
    "use kind:range or kind:anchor for a text edit"
  );
}

function parseVersion(value: string): [number, number, number] | undefined {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(value.trim());
  if (match === null) return undefined;
  const [major, minor, patch] = [match[1], match[2], match[3]].map((part) => Number(part ?? "0"));
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return [major, minor, patch];
}

/** True when `found` is at least AST_PARSER_MIN_VERSION. Unparseable reads false. */
export function meetsMinVersion(found: string): boolean {
  const have = parseVersion(found);
  const want = parseVersion(AST_PARSER_MIN_VERSION);
  if (have === undefined || want === undefined) return false;
  for (let i = 0; i < 3; i += 1) {
    const a = have[i] ?? 0;
    const b = want[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

export function versionMessage(found: string): string {
  return (
    `edit: ${AST_PARSER_BINARY} ${found.trim()} is older than the supported ` +
    `${AST_PARSER_MIN_VERSION} - upgrade it, or use kind:range for a text edit`
  );
}

export function missingParserMessage(): string {
  return (
    `edit: ${AST_PARSER_BINARY} is not installed or not on PATH - install it ` +
    "(`brew install ast-grep` or `npm i -g @ast-grep/cli`), or use kind:range for a text edit"
  );
}

/**
 * Preflight probe: a tree-sitter parser always returns a tree, so a syntax
 * error surfaces as ERROR nodes rather than a failed parse. This inline rule
 * matches them. It catches structural corruption, NOT every syntax error -
 * recoverable mistakes (an unclosed block at EOF) parse clean. Stated so the
 * guarantee is not read as more than it is.
 */
export function parseProbeRule(lang: AstLanguage): string {
  return JSON.stringify({ id: "sypi-parse-error", language: lang, rule: { kind: "ERROR" } });
}

export function parseFailureMessage(path: string, line: number): string {
  return (
    `edit ${path}: syntax error at L${line} - kind:ast refuses to rewrite an unparseable file; ` +
    "fix the syntax, or use kind:range for a text edit"
  );
}

export function patternFailureMessage(pattern: string, detail: string): string {
  return `edit: pattern \`${pattern}\` does not parse - ${detail.trim() || "check the pattern"}`;
}
