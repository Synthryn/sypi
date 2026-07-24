/**
 * jardopi-verify/remedy: file-scoped fix hints for fixable lint noise (T-390).
 *
 * On `prettier/prettier` warnings the agent hand-counted leading spaces across
 * several edits, then reached for the repo-wide `format` script, which timed out
 * at 60s. A single-file `prettier --write <file>` (or `eslint --fix <file>`)
 * fixes it in seconds. When a red gate's output shows prettier or fixable-lint
 * warnings, this builds a remedy hint that names the exact offending file(s) and
 * the file-scoped command, and steers away from any repo-wide package script.
 *
 * Deterministic, no LLM: it reads the parsed findings (preferred) and the raw
 * output, and never invents a path not present in one of them.
 */
import type { Finding } from "../../core/index.ts";

/** Offending files listed in the hint before the tail collapses into a count. */
const MAX_FILES = 6;

/** True when a finding is a prettier-formatting violation. */
function isPrettier(finding: Finding): boolean {
  return finding.ruleId === "prettier/prettier";
}

/**
 * Detect a prettier-formatting signal in raw gate output, for the case where the
 * findings did not carry the rule id (an output-tail-only failure).
 */
function outputHasPrettier(output: string): boolean {
  return /prettier\/prettier/.test(output) || /\[warning\]\s+.*\bprettier\b/i.test(output);
}

/** Detect an eslint "potentially fixable with --fix" signal in raw output. */
function outputHasFixableLint(output: string): boolean {
  return /potentially fixable with the [`']?--fix/i.test(output);
}

/** Distinct offending files from findings matching `pred`, capped and ordered. */
function filesOf(findings: readonly Finding[], pred: (f: Finding) => boolean): string[] {
  const seen = new Set<string>();
  for (const finding of findings) {
    if (pred(finding) && finding.file !== undefined && finding.file !== "") seen.add(finding.file);
  }
  return [...seen];
}

/** Render up to `MAX_FILES` paths for a file-scoped command, with a tail count. */
function fileList(files: readonly string[]): string {
  const shown = files.slice(0, MAX_FILES);
  const tail = files.length > MAX_FILES ? ` (+${files.length - MAX_FILES} more)` : "";
  return `${shown.join(" ")}${tail}`;
}

/**
 * Build a remedy hint for fixable formatting/lint failures, or `undefined` when
 * the failure is not of that kind. Prefers findings for exact offending paths;
 * falls back to `changedFiles` when the output only signalled the rule in prose.
 * Never names a repo-wide script.
 */
export function buildRemedyHint(
  findings: readonly Finding[],
  output: string,
  changedFiles: readonly string[],
): string | undefined {
  const prettierFiles = filesOf(findings, isPrettier);
  const fixableFiles = filesOf(findings, (f) => f.severity !== "error" && !isPrettier(f));

  const prettierSignal = prettierFiles.length > 0 || outputHasPrettier(output);
  const fixableSignal = outputHasFixableLint(output);
  if (!prettierSignal && !fixableSignal) return undefined;

  const lines: string[] = [
    "remedy: these look auto-fixable - run the file-scoped fixer, not the repo-wide format script (it can time out):",
  ];

  if (prettierSignal) {
    const files = prettierFiles.length > 0 ? prettierFiles : [...changedFiles];
    lines.push(
      files.length > 0
        ? `  npx prettier --write ${fileList(files)}`
        : "  npx prettier --write <file>",
    );
  }
  if (fixableSignal) {
    const files = fixableFiles.length > 0 ? fixableFiles : [...changedFiles];
    lines.push(
      files.length > 0 ? `  npx eslint --fix ${fileList(files)}` : "  npx eslint --fix <file>",
    );
  }

  return lines.join("\n");
}
