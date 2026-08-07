/** Offending files listed in the hint before the tail collapses into a count. */
const MAX_FILES = 6;
/** True when a finding is a prettier-formatting violation. */
function isPrettier(finding) {
  return finding.ruleId === "prettier/prettier";
}
/**
 * Detect a prettier-formatting signal in raw gate output, for the case where the
 * findings did not carry the rule id (an output-tail-only failure).
 */
function outputHasPrettier(output) {
  return /prettier\/prettier/.test(output) || /\[warning\]\s+.*\bprettier\b/i.test(output);
}
/** Detect an eslint "potentially fixable with --fix" signal in raw output. */
function outputHasFixableLint(output) {
  return /potentially fixable with the [`']?--fix/i.test(output);
}
/** Distinct offending files from findings matching `pred`, capped and ordered. */
function filesOf(findings, pred) {
  const seen = new Set();
  for (const finding of findings) {
    if (pred(finding) && finding.file !== undefined && finding.file !== "") seen.add(finding.file);
  }
  return [...seen];
}
/** Render up to `MAX_FILES` paths for a file-scoped command, with a tail count. */
function fileList(files) {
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
export function buildRemedyHint(findings, output, changedFiles) {
  const prettierFiles = filesOf(findings, isPrettier);
  const fixableFiles = filesOf(findings, (f) => f.severity !== "error" && !isPrettier(f));
  const prettierSignal = prettierFiles.length > 0 || outputHasPrettier(output);
  const fixableSignal = outputHasFixableLint(output);
  if (!prettierSignal && !fixableSignal) return undefined;
  const lines = [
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
