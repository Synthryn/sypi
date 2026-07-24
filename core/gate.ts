/**
 * jardopi-core/gate — discover a repo's REAL verification gate (package.json
 * scripts, Makefile/justfile target, or pre-commit config; nothing hardcoded)
 * and normalize a gate run's output into fingerprinted findings.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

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

/** Filenames that mark a directory as a repo root with a runnable gate. */
const MAKEFILE_NAMES = ["Makefile", "makefile", "GNUmakefile"] as const;
const JUSTFILE_NAMES = ["justfile", "Justfile", ".justfile"] as const;
const PRECOMMIT_NAMES = [".pre-commit-config.yaml", ".pre-commit-config.yml"] as const;

type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

function detectPackageManager(cwd: string): PackageManager {
  if (existsSync(join(cwd, "bun.lockb")) || existsSync(join(cwd, "bun.lock"))) return "bun";
  if (existsSync(join(cwd, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(cwd, "yarn.lock"))) return "yarn";
  return "npm";
}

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
  const path = MAKEFILE_NAMES.map((n) => join(cwd, n)).find((p) => existsSync(p));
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
  const path = JUSTFILE_NAMES.map((n) => join(cwd, n)).find((p) => existsSync(p));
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
  const path = PRECOMMIT_NAMES.map((n) => join(cwd, n)).find((p) => existsSync(p));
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
 * Discover the verification gate a repo actually runs, trying package.json,
 * Makefile, justfile, then pre-commit in order. `found: false` when none exist.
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

/** Every filename whose presence marks a directory as a gate-bearing repo root. */
const GATE_MARKERS: readonly string[] = [
  "package.json",
  ...MAKEFILE_NAMES,
  ...JUSTFILE_NAMES,
  ...PRECOMMIT_NAMES,
];

/** True when `dir` holds any gate marker file (the same set discovery keys off). */
function hasGateMarker(dir: string): boolean {
  return GATE_MARKERS.some((name) => existsSync(join(dir, name)));
}

/** True when `child` is `parent` itself or nested beneath it. */
function isWithin(child: string, parent: string): boolean {
  if (child === parent) return true;
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Find the gate root for an edited file: walk upward from `startDir` to
 * `ceiling` (inclusive) and return the nearest directory holding a gate marker
 * (package.json, Makefile, justfile, or pre-commit config) — i.e. the file's
 * enclosing repo. `ceiling` (the session cwd) bounds the walk so it never climbs
 * above it. Returns `undefined` when no marker exists between `startDir` and
 * `ceiling`, letting the caller fall back to `ceiling`. When `startDir` is not
 * under `ceiling`, only `startDir` itself is inspected.
 */
export function findGateRoot(startDir: string, ceiling: string): string | undefined {
  const top = resolve(ceiling);
  let dir = resolve(startDir);
  if (!isWithin(dir, top)) return hasGateMarker(dir) ? dir : undefined;
  for (;;) {
    if (hasGateMarker(dir)) return dir;
    if (dir === top) return undefined; // reached the ceiling with no marker
    dir = dirname(dir);
  }
}

// ---------------------------------------------------------------------------
// Result normalization
// ---------------------------------------------------------------------------

export type Severity = "error" | "warning" | "info";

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

export interface GateResult {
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
 * Compute a finding's stable fingerprint. Line/column are excluded so
 * identity survives unrelated edits elsewhere in the file.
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
 * Parse a gate run's combined output into findings. Best-effort: unrecognized
 * lines are ignored. `ok` follows `exitCode` when supplied, else no errors seen.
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
