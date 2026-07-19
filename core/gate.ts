/**
 * jardopi-core/gate — discover a repo's REAL verification gate and normalize
 * its output (T-217).
 *
 * Two independent halves:
 *
 *  1. `discoverGate(cwd)` sniffs the project's own config for the gate it
 *     actually runs — package.json scripts (prefer `check`, else the
 *     `typecheck`/`lint`/`test` set), a Makefile/justfile `check|test|lint`
 *     target, or a pre-commit config. Nothing about oxlint/tsc/vitest is
 *     hardcoded; a repo that simply does not test yields an explicit
 *     `found: false` descriptor, which is a valid answer, not an error.
 *
 *  2. `parseGateOutput(text)` turns a gate run's stdout/stderr into a
 *     normalized, SARIF-ish result: a list of findings each carrying a stable
 *     `fingerprint` so a caller can triage new-vs-existing across runs. It is
 *     deliberately best-effort — unrecognized lines are ignored, never fatal.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/** Which config file the gate was discovered from. */
export type GateSource = "package.json" | "makefile" | "justfile" | "pre-commit" | "none";

/** A single command to invoke, split for `spawn`-style execution. */
export interface GateCommand {
  /** Executable, e.g. `"npm"`. */
  command: string;
  /** Arguments, e.g. `["run", "check"]`. */
  args: string[];
  /** Human-readable form, e.g. `"npm run check"`. */
  label: string;
}

/** Normalized description of a repo's verification gate. */
export interface GateDescriptor {
  /** False when no gate could be discovered — a valid outcome, not an error. */
  found: boolean;
  /** Where the gate came from. `"none"` when `found` is false. */
  source: GateSource;
  /** Command(s) to run, in order. Empty when `found` is false. */
  commands: GateCommand[];
  /** One-line explanation of what was (or was not) found. */
  reason: string;
}

/** JS package managers, detected by lockfile. */
type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** Detect the package manager from lockfiles; default `npm`. */
function detectPackageManager(cwd: string): PackageManager {
  if (existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))) return "bun";
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  return "npm";
}

/** Build a `run <script>` invocation for the given package manager. */
function scriptCommand(pm: PackageManager, script: string): GateCommand {
  // yarn runs a script as `yarn <script>`; npm/pnpm/bun need the `run` verb to
  // avoid colliding with built-in subcommands (e.g. `npm test` works but
  // `npm typecheck` does not, and `bun test` hits bun's own test runner).
  const args = pm === "yarn" ? [script] : ["run", script];
  return { command: pm, args, label: `${pm} ${args.join(" ")}` };
}

/** Scripts we treat as a verification gate, in descending preference. */
const GATE_SCRIPTS = ["typecheck", "lint", "test"] as const;

function discoverFromPackageJson(cwd: string): GateDescriptor | undefined {
  const path = join(cwd, "package.json");
  if (!existsSync(path)) return undefined;
  let scripts: Record<string, string>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    const raw =
      typeof parsed === "object" && parsed !== null && "scripts" in parsed
        ? (parsed as { scripts?: unknown }).scripts
        : undefined;
    scripts = typeof raw === "object" && raw !== null ? (raw as Record<string, string>) : {};
  } catch {
    // Malformed package.json: tolerate, let another source answer.
    return undefined;
  }

  const pm = detectPackageManager(cwd);

  if (typeof scripts["check"] === "string") {
    return {
      found: true,
      source: "package.json",
      commands: [scriptCommand(pm, "check")],
      reason: `package.json "check" script`,
    };
  }

  const present = GATE_SCRIPTS.filter((name) => typeof scripts[name] === "string");
  if (present.length > 0) {
    return {
      found: true,
      source: "package.json",
      commands: present.map((name) => scriptCommand(pm, name)),
      reason: `package.json ${present.map((n) => `"${n}"`).join(" + ")} script(s)`,
    };
  }
  return undefined;
}

/** Parse the target/recipe names a Makefile or justfile declares. */
function ruleTargets(text: string): Set<string> {
  const targets = new Set<string>();
  for (const line of text.split("\n")) {
    // A target/recipe: name at column 0 (optionally with params) ending in `:`,
    // but not a `:=` variable assignment.
    const match = /^([A-Za-z0-9_.-]+)(?:\s+[^:\n]*)?:(?!=)/.exec(line);
    if (match?.[1] !== undefined) targets.add(match[1]);
  }
  return targets;
}

/** Pick the best gate target present, in `check` > `test` > `lint` order. */
function pickTarget(targets: Set<string>): string | undefined {
  for (const name of ["check", "test", "lint"]) {
    if (targets.has(name)) return name;
  }
  return undefined;
}

/** Read a file as UTF-8, or "" if it exists but can't be read (perms, etc.). */
function readFileSafe(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function discoverFromMakefile(cwd: string): GateDescriptor | undefined {
  const path = ["Makefile", "makefile", "GNUmakefile"]
    .map((n) => join(cwd, n))
    .find((p) => existsSync(p));
  if (path === undefined) return undefined;
  const target = pickTarget(ruleTargets(readFileSafe(path)));
  if (target === undefined) return undefined;
  return {
    found: true,
    source: "makefile",
    commands: [{ command: "make", args: [target], label: `make ${target}` }],
    reason: `Makefile "${target}" target`,
  };
}

function discoverFromJustfile(cwd: string): GateDescriptor | undefined {
  const path = ["justfile", "Justfile", ".justfile"]
    .map((n) => join(cwd, n))
    .find((p) => existsSync(p));
  if (path === undefined) return undefined;
  const target = pickTarget(ruleTargets(readFileSafe(path)));
  if (target === undefined) return undefined;
  return {
    found: true,
    source: "justfile",
    commands: [{ command: "just", args: [target], label: `just ${target}` }],
    reason: `justfile "${target}" recipe`,
  };
}

function discoverFromPreCommit(cwd: string): GateDescriptor | undefined {
  const path = [".pre-commit-config.yaml", ".pre-commit-config.yml"]
    .map((n) => join(cwd, n))
    .find((p) => existsSync(p));
  if (path === undefined) return undefined;
  return {
    found: true,
    source: "pre-commit",
    commands: [
      { command: "pre-commit", args: ["run", "--all-files"], label: "pre-commit run --all-files" },
    ],
    reason: "pre-commit config",
  };
}

/**
 * Discover the verification gate a repo actually runs. Sources are consulted in
 * a fixed priority — package.json, Makefile, justfile, pre-commit — and the
 * first that yields a gate wins. Returns `{ found: false, source: "none" }`
 * when nothing is detected; that is a valid answer (some repos do not test).
 */
export function discoverGate(cwd: string): GateDescriptor {
  const found =
    discoverFromPackageJson(cwd) ??
    discoverFromMakefile(cwd) ??
    discoverFromJustfile(cwd) ??
    discoverFromPreCommit(cwd);
  return (
    found ?? {
      found: false,
      source: "none",
      commands: [],
      reason: "no package.json scripts, Makefile/justfile targets, or pre-commit config found",
    }
  );
}

// ---------------------------------------------------------------------------
// Result normalization
// ---------------------------------------------------------------------------

/** Severity of a normalized finding. */
export type Severity = "error" | "warning" | "info";

/** One normalized diagnostic from a gate run. */
export interface Finding {
  /**
   * Stable identity for new-vs-existing triage. Derived from the relative file,
   * severity, rule id, and message — deliberately NOT the line number, so a
   * finding keeps its identity when unrelated edits shift it up or down.
   */
  fingerprint: string;
  /** Source file, relativized against `cwd` when provided. */
  file?: string;
  line?: number;
  column?: number;
  severity: Severity;
  /** Rule/error code when the tool emits one (e.g. `TS2345`, `no-unused-vars`). */
  ruleId?: string;
  message: string;
}

/** Normalized result of parsing a gate run. */
export interface GateResult {
  /** True when the gate passed. */
  ok: boolean;
  findings: Finding[];
}

export interface ParseOptions {
  /** Relativize absolute file paths against this dir, for stable fingerprints. */
  cwd?: string;
  /**
   * The gate process exit code, when known — authoritative for `ok`. Absent,
   * `ok` is inferred from the presence of any error-severity finding.
   */
  exitCode?: number;
}

interface RawMatch {
  file: string;
  line?: number;
  column?: number;
  severity: Severity;
  ruleId?: string;
  message: string;
}

function toSeverity(word: string): Severity {
  const w = word.toLowerCase();
  if (w === "error") return "error";
  if (w === "warning" || w === "warn") return "warning";
  return "info";
}

/** Extract a trailing `[rule-id]` from a message, if present. */
function splitTrailingRule(message: string): { message: string; ruleId?: string } {
  const match = /^(.*?)\s+\[([A-Za-z0-9_./-]+)\]\s*$/.exec(message);
  if (match?.[1] !== undefined && match[2] !== undefined) {
    return { message: match[1], ruleId: match[2] };
  }
  return { message };
}

/**
 * Line matchers, tried in order. Each returns a `RawMatch` or `undefined`.
 * Covers the common compiler/linter shapes; anything unmatched is skipped.
 */
const MATCHERS: Array<(line: string) => RawMatch | undefined> = [
  // tsc: `src/x.ts(12,5): error TS2345: message`
  (line) => {
    const m = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+([A-Za-z]+\d+):\s+(.*)$/.exec(line);
    if (m === null) return undefined;
    const [, file, ln, col, sev, rule, msg] = m;
    if (file === undefined || sev === undefined || msg === undefined) return undefined;
    return {
      file,
      ...(ln === undefined ? {} : { line: Number(ln) }),
      ...(col === undefined ? {} : { column: Number(col) }),
      severity: toSeverity(sev),
      ...(rule === undefined ? {} : { ruleId: rule }),
      message: msg,
    };
  },
  // gcc/eslint: `src/x.ts:12:5: error: message [rule]`
  (line) => {
    const m = /^(.+?):(\d+):(\d+):\s+(error|warning|warn|info|note):\s+(.*)$/.exec(line);
    if (m === null) return undefined;
    const [, file, ln, col, sev, msg] = m;
    if (file === undefined || sev === undefined || msg === undefined) return undefined;
    const { message, ruleId } = splitTrailingRule(msg);
    return {
      file,
      ...(ln === undefined ? {} : { line: Number(ln) }),
      ...(col === undefined ? {} : { column: Number(col) }),
      severity: toSeverity(sev),
      ...(ruleId === undefined ? {} : { ruleId }),
      message,
    };
  },
  // gcc/eslint without a column: `src/x.ts:12: error: message [rule]`
  (line) => {
    const m = /^(.+?):(\d+):\s+(error|warning|warn|info|note):\s+(.*)$/.exec(line);
    if (m === null) return undefined;
    const [, file, ln, sev, msg] = m;
    if (file === undefined || sev === undefined || msg === undefined) return undefined;
    const { message, ruleId } = splitTrailingRule(msg);
    return {
      file,
      ...(ln === undefined ? {} : { line: Number(ln) }),
      severity: toSeverity(sev),
      ...(ruleId === undefined ? {} : { ruleId }),
      message,
    };
  },
];

function relativize(file: string, cwd: string | undefined): string {
  if (cwd === undefined || !isAbsolute(file)) return file;
  const rel = relative(cwd, file);
  return rel === "" ? file : rel;
}

/**
 * Compute a finding's stable fingerprint. Line/column are intentionally
 * excluded so identity survives edits elsewhere in the file; two findings that
 * differ only by position collapse to one identity, which is the intended
 * new-vs-existing triage behavior.
 */
export function findingFingerprint(parts: {
  file?: string;
  severity: Severity;
  ruleId?: string;
  message: string;
}): string {
  const key = [parts.file ?? "", parts.severity, parts.ruleId ?? "", parts.message].join(" ");
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/**
 * Parse a gate run's combined output into a normalized result. Best-effort:
 * recognized diagnostic lines become findings with stable fingerprints;
 * everything else is ignored. `ok` follows `exitCode` when supplied, otherwise
 * it is true exactly when no error-severity finding was seen.
 */
export function parseGateOutput(output: string, options: ParseOptions = {}): GateResult {
  const findings: Finding[] = [];
  for (const rawLine of output.split("\n")) {
    const line = rawLine.replace(/\r$/, "").trimEnd();
    if (line === "") continue;
    let raw: RawMatch | undefined;
    for (const matcher of MATCHERS) {
      raw = matcher(line);
      if (raw !== undefined) break;
    }
    if (raw === undefined) continue;
    const file = relativize(raw.file, options.cwd);
    findings.push({
      fingerprint: findingFingerprint({
        file,
        severity: raw.severity,
        ...(raw.ruleId === undefined ? {} : { ruleId: raw.ruleId }),
        message: raw.message,
      }),
      file,
      ...(raw.line === undefined ? {} : { line: raw.line }),
      ...(raw.column === undefined ? {} : { column: raw.column }),
      severity: raw.severity,
      ...(raw.ruleId === undefined ? {} : { ruleId: raw.ruleId }),
      message: raw.message,
    });
  }
  const ok =
    options.exitCode === undefined
      ? !findings.some((f) => f.severity === "error")
      : options.exitCode === 0;
  return { ok, findings };
}
