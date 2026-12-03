/**
 * Tool-specific summaries of command output: test runners, compilers, package installs and git.
 * The raw output is untouched (the host keeps it, and `original-read` returns it); a shape only
 * decides which lines the short projection leads with.
 */
export interface Shape {
  readonly name: string;
  readonly lines: readonly string[];
}

// eslint-disable-next-line no-control-regex -- stripping terminal colour codes
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu;
const MAX_LISTED = 20;

const match = (rows: readonly string[], pattern: RegExp): string[] =>
  rows.filter((row) => pattern.test(row)).map((row) => row.trim());
const unique = (rows: readonly string[]): string[] => [...new Set(rows)];
/** At most `max` rows, then a count of the rest. */
function listed(rows: readonly string[], max = MAX_LISTED): string[] {
  const all = unique(rows);
  return all.length <= max ? all : [...all.slice(0, max), `… and ${all.length - max} more`];
}
const found = (text: string, pattern: RegExp): boolean => pattern.test(text);

type Detector = (text: string, rows: string[]) => Shape | undefined;

const jsTests: Detector = (text, rows) => {
  if (!found(text, /^\s*(?:Test Files|Test Suites:|Tests:?)\s+.*(?:passed|failed|total)/mu))
    return undefined;
  return {
    name: "test run",
    lines: [
      ...match(rows, /^\s*(?:Test Files|Test Suites:|Tests:?|Duration|Time:|Snapshots:)\s/u),
      ...listed(match(rows, /^\s*(?:FAIL|×|✕|✗|●)\s/u)),
      ...listed(match(rows, /^\s*(?:AssertionError|TypeError|ReferenceError|Error):/u), 5),
    ],
  };
};
const pytest: Detector = (text, rows) => {
  if (!found(text, /^=+ .*\b(?:passed|failed|errors?|skipped)\b.* in [\d.]+s/mu)) return undefined;
  return {
    name: "pytest",
    lines: [...match(rows, /^=+ .*\bin [\d.]+s/u), ...listed(match(rows, /^(?:FAILED|ERROR) /u))],
  };
};
const cargoTests: Detector = (text, rows) => {
  if (!found(text, /^test result: /mu)) return undefined;
  return {
    name: "cargo test",
    lines: [
      ...match(rows, /^test result: /u),
      ...listed(match(rows, /^test .* \.\.\. FAILED$/u)),
      ...listed(match(rows, /^thread '.*' panicked at/u), 10),
    ],
  };
};
const goTests: Detector = (text, rows) => {
  if (!found(text, /^(?:ok|FAIL|---\s+FAIL)[\s:]/mu) || !found(text, /^(?:ok|FAIL)\s+\S+\s/mu))
    return undefined;
  const ok = rows.filter((row) => /^ok\s+\S+/u.test(row)).length;
  return {
    name: "go test",
    lines: [
      `${ok} package${ok === 1 ? "" : "s"} ok`,
      ...listed(match(rows, /^(?:FAIL\s|---\s+FAIL:|panic:)/u)),
    ],
  };
};
const compiler: Detector = (text, rows) => {
  const errors = rows.filter((row) => /\berror TS\d+:|^error(?:\[E\d+\])?:|: error:/u.test(row));
  const finished = found(text, /^\s+Finished\s/mu);
  if (errors.length === 0 && !finished) return undefined;
  const warnings = rows.filter((row) => /^warning(?:\[\w+\])?:|\bwarning TS\d+:/u.test(row)).length;
  const compiled = rows.filter((row) => /^\s+Compiling\s/u.test(row)).length;
  return {
    name: errors.length > 0 ? "build failed" : "build",
    lines: [
      ...(compiled > 0 ? [`${compiled} crates compiled`] : []),
      ...match(rows, /^\s+Finished\s|^Found \d+ errors?|^error: could not compile/u),
      ...(errors.length > 0 ? [`${errors.length} error${errors.length === 1 ? "" : "s"}`] : []),
      ...(warnings > 0 ? [`${warnings} warnings`] : []),
      ...listed(errors.map((row) => row.trim())),
    ],
  };
};
const install: Detector = (text, rows) => {
  if (
    !found(
      text,
      /^(?:added|removed|changed|up to date)\b.*\bpackages?\b|^Packages: [+-]\d|^Done in |^Successfully installed |^success Saved lockfile|\d+ packages? installed|^Lockfile is up to date/mu,
    )
  )
    return undefined;
  const warnings = rows.filter((row) => /^(?:npm )?warn\b|^ WARN |deprecated/iu.test(row)).length;
  return {
    name: "install",
    lines: [
      ...match(
        rows,
        /^(?:added|removed|changed|up to date)\b.*\bpackages?\b|^Packages: |^Done in |^Successfully installed |^success |\d+ packages? installed|^Lockfile is up to date|^Progress: .*done/u,
      ).slice(0, 6),
      ...(warnings > 0 ? [`${warnings} warnings or deprecations`] : []),
      ...listed(match(rows, /^(?:npm error|npm ERR!|error\b| ERR_PNPM|ERROR:)/u), 10),
    ],
  };
};
const gitStatus: Detector = (text, rows) => {
  if (
    !found(text, /^(?:On branch |HEAD detached)/mu) ||
    !found(text, /^(?:Changes |Untracked files|nothing to commit)/mu)
  )
    return undefined;
  const sections: Record<string, string[]> = {};
  let section = "";
  for (const row of rows) {
    const heading =
      /^(Changes to be committed|Changes not staged for commit|Untracked files|Unmerged paths):/u.exec(
        row,
      );
    if (heading) section = heading[1] ?? "";
    else if (section && /^\t\S/u.test(row)) (sections[section] ??= []).push(row.trim());
  }
  return {
    name: "git status",
    lines: [
      ...match(rows, /^(?:On branch |HEAD detached|Your branch |nothing to commit)/u),
      ...Object.entries(sections).flatMap(([name, files]) => [
        `${name}: ${files.length}`,
        ...listed(files, 15),
      ]),
    ],
  };
};
const gitDiff: Detector = (text, rows) => {
  if (!found(text, /^diff --git /mu)) return undefined;
  const files: { path: string; added: number; removed: number }[] = [];
  for (const row of rows) {
    const header = /^diff --git a\/(.*) b\/.*$/u.exec(row);
    if (header) files.push({ path: header[1] ?? "", added: 0, removed: 0 });
    const last = files.at(-1);
    if (!last || /^(?:\+\+\+|---) /u.test(row)) continue;
    if (row.startsWith("+")) last.added += 1;
    else if (row.startsWith("-")) last.removed += 1;
  }
  const added = files.reduce((sum, file) => sum + file.added, 0);
  const removed = files.reduce((sum, file) => sum + file.removed, 0);
  return {
    name: "git diff",
    lines: [
      `${files.length} file${files.length === 1 ? "" : "s"} changed, +${added} -${removed}`,
      ...listed(
        files.map((file) => `${file.path} +${file.added} -${file.removed}`),
        25,
      ),
    ],
  };
};

const DETECTORS: readonly Detector[] = [
  jsTests,
  pytest,
  cargoTests,
  goTests,
  gitDiff,
  gitStatus,
  install,
  compiler,
];

/** The first matching tool shape of the command's combined output, or undefined when none matches. */
export function shapeOf(stdout: string, stderr: string): Shape | undefined {
  const text = `${stdout}\n${stderr}`.replace(ANSI, "");
  const rows = text.split(/\r?\n/u);
  for (const detect of DETECTORS) {
    const shape = detect(text, rows);
    if (shape && shape.lines.length > 0) return shape;
  }
  return undefined;
}
