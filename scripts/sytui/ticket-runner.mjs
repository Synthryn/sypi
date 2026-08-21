#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const TICKET_PATTERN = /^P[0-5]-[0-9]{2}$/;
const PLAN_TICKET_HEADING_PATTERN = /^#### (P[0-5]-[0-9]{2}) - (\S(?:.*\S)?)$/;
const PHASE_PATTERN = /^P[0-5]$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const RECEIPT_ARTIFACT = "result.json";
const COMMON_ARTIFACTS = ["entry.json", RECEIPT_ARTIFACT, "commands.txt", "handoff.md"];
const CURRENT_RECEIPT_SCHEMA_VERSION = 2;
const LEGACY_RECEIPT_SCHEMA_VERSION = 1;
const READ_MEMO_MAX_BYTES = 16 * 1024 * 1024;
const MAX_AUTHORIZED_ANCESTRY_COMMITS = 16;
const GIT_ANCESTRY_OVERRIDE_KEYS = Object.freeze([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_NAMESPACE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_QUARANTINE_PATH",
  "GIT_REPLACE_REF_BASE",
  "GIT_WORK_TREE",
]);
const NO_FOLLOW = fsConstants.O_NOFOLLOW ?? 0;
let artifactWriteSequence = 0;
const P402_RELEASE_TARGET_IDS = Object.freeze([
  "darwin-arm64-pty",
  "linux-x64-pty",
  "windows-x64-conpty",
  "darwin-arm64-tmux",
  "linux-x64-zellij",
  "linux-x64-screen",
]);
const P402_SCHEDULE_IDS = Object.freeze([
  "nightly-parser-fuzz",
  "nightly-adversarial",
  "weekly-parser-fuzz",
  "weekly-adversarial",
  "weekly-release-lab",
]);
const REGISTER_GATE_BY_STATE = Object.freeze({
  planned: Object.freeze(["not-run"]),
  reserved: Object.freeze(["not-run", "reserved"]),
  in_progress: Object.freeze(["in_progress", "in-progress", "not-run", "running"]),
  review: Object.freeze(["not-run", "pending", "review"]),
  accepted: Object.freeze(["accepted", "passed"]),
  blocked: Object.freeze(["blocked"]),
  reverted: Object.freeze(["not-run", "reverted"]),
});
const ACTIVE_TICKET_STATES = new Set(["reserved", "in_progress", "review"]);
const SUPPORTED_SCHEMA_KEYS = new Set([
  "$id",
  "$schema",
  "additionalProperties",
  "const",
  "enum",
  "items",
  "minItems",
  "minLength",
  "pattern",
  "properties",
  "required",
  "type",
  "uniqueItems",
]);
const FOCUSED_COMMANDS = new Map([
  [
    "P0-00",
    [process.execPath, "scripts/sytui/ticket-runner.mjs", "bootstrap", "--ticket", "P0-00"],
  ],
  ["P0-01", [process.execPath, "--test", "scripts/sytui/ticket-runner.test.mjs"]],
  ["P0-02", ["npm", "--prefix", "packages/sytui-spec", "run", "test"]],
  ["P0-03", ["npm", "--prefix", "packages/sytui-spec", "run", "ticket:p0-03"]],
  [
    "P0-04",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
    ],
  ],
  [
    "P0-05",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-testing",
      "--config",
      "vitest.config.ts",
    ],
  ],
  [
    "P0-06",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
    ],
  ],
  ["P0-07", [process.execPath, "--test", "scripts/sytui/localization.test.mjs"]],
  ["P0-08", [process.execPath, "scripts/sytui/check-quality.mjs", "--check"]],
  [
    "P1-01",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
    ],
  ],
  [
    "P1-02",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/lifecycle.test.ts",
    ],
  ],
  [
    "P1-03",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/layout.test.ts",
    ],
  ],
  [
    "P1-04",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/unicode.test.ts",
    ],
  ],
  [
    "P1-05",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/frame.test.ts",
    ],
  ],
  [
    "P1-06",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/style.test.ts",
    ],
  ],
  [
    "P1-07",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-core",
      "--config",
      "vitest.config.ts",
      "test/interaction.test.ts",
    ],
  ],
  ["P1-08", [process.execPath, "scripts/sytui/p1-08-focused.mjs"]],
  ["P1-09", [process.execPath, "scripts/sytui/p1-09-focused.mjs"]],
  ["P1-10", [process.execPath, "scripts/sytui/p1-10-focused.mjs"]],
  [
    "P2-01",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-host-node",
      "--config",
      "vitest.config.ts",
      "test/parser.test.ts",
    ],
  ],
  [
    "P2-02",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-host-node",
      "--config",
      "vitest.config.ts",
      "test/session.test.ts",
      "test/writer.test.ts",
      "test/mode-lease.test.ts",
    ],
  ],
  [
    "P2-03",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-host-node",
      "--config",
      "vitest.config.ts",
      "test/encoder.test.ts",
      "test/plain-floor.test.ts",
    ],
  ],
  [
    "P2-04",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-host-node",
      "--config",
      "vitest.config.ts",
      "test/capability.test.ts",
      "test/probe.test.ts",
    ],
  ],
  [
    "P2-05",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-host-node",
      "--config",
      "vitest.config.ts",
      "test/host-node.test.ts",
      "test/platform-adapter.test.ts",
    ],
  ],
  ["P2-06", ["npm", "--prefix", "packages/tui", "run", "test"]],
  ["P3-01", ["npm", "--prefix", "packages/sytui-vue", "run", "test"]],
  ["P3-02", [process.execPath, "packages/sytui-solid/test/focused.mjs"]],
  [
    "P3-03",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-react",
      "--config",
      "vitest.config.ts",
    ],
  ],
  [
    "P3-05",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-extension-sdk",
      "--config",
      "vitest.config.ts",
    ],
  ],
  [
    "P3-06",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-extension-host",
      "--config",
      "vitest.config.ts",
    ],
  ],
  ["P3-07", [process.execPath, "scripts/sytui/p3-07-focused.mjs"]],
  ["P3-08", ["npm", "--prefix", "packages/sytui-testing", "run", "ticket:p3-08"]],
  ["P4-01", [process.execPath, "scripts/sytui/p4-01-focused.mjs"]],
  ["P4-02", [process.execPath, "scripts/sytui/p4-02-focused.mjs"]],
  ["P4-03", [process.execPath, "scripts/sytui/p4-03-focused.mjs"]],
  ["P4-05", [process.execPath, "scripts/sytui/p4-05-focused.mjs"]],
  ["P4-06", [process.execPath, "benchmarks/sytui/native-gate.mjs"]],
  ["P3-09", ["npm", "--prefix", "packages/sytui-testing", "run", "ticket:p3-09"]],
  [
    "P4-04",
    [
      process.execPath,
      "node_modules/vitest/vitest.mjs",
      "run",
      "--root",
      "packages/sytui-testing",
      "--config",
      "vitest.config.ts",
      "test/dedicated-benchmark.test.ts",
    ],
  ],
]);

export class TicketRunnerError extends Error {
  constructor(code, message, remedy) {
    super(message);
    this.code = code;
    this.remedy = remedy;
  }
}

export function focusedCommand(ticketId) {
  const command = FOCUSED_COMMANDS.get(ticketId);
  return command === undefined ? null : [...command];
}

function fail(code, message, remedy) {
  throw new TicketRunnerError(code, message, remedy);
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function failPath(code, label, path, detail, remedy) {
  fail(code, `${label} at ${path} is unsafe${detail === undefined ? "" : `: ${detail}`}`, remedy);
}

function pathWithin(root, candidate) {
  const path = relative(root, candidate);
  return (
    path !== "" &&
    path !== ".." &&
    !path.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
    !isAbsolute(path)
  );
}

function pathAncestors(path) {
  const absolute = resolve(path);
  const ancestors = [];
  let current = absolute;
  while (true) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return ancestors.toReversed();
}

function statField(value) {
  return typeof value === "bigint" ? value.toString() : String(value);
}

function statTimestamp(nanoseconds, milliseconds) {
  return nanoseconds === undefined ? statField(milliseconds) : statField(nanoseconds);
}

function statIdentity(stats, includeMetadata = false) {
  const identity = {
    device: statField(stats.dev),
    inode: statField(stats.ino),
    mode: statField(
      typeof stats.mode === "bigint" ? stats.mode & 0o170000n : stats.mode & 0o170000,
    ),
  };
  if (includeMetadata) {
    return {
      ...identity,
      ctime: statTimestamp(stats.ctimeNs, stats.ctimeMs),
      mtime: statTimestamp(stats.mtimeNs, stats.mtimeMs),
      size: statField(stats.size),
    };
  }
  return identity;
}

function sameStatIdentity(left, right, includeMetadata = false) {
  const expected = statIdentity(left, includeMetadata);
  const actual = statIdentity(right, includeMetadata);
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

function snapshotPath(
  path,
  label,
  code = "GATE",
  allowMissingFinal = false,
  includeMetadata = false,
) {
  const absolute = resolve(path);
  const snapshot = [];
  for (const ancestor of pathAncestors(absolute)) {
    let stats;
    try {
      stats = lstatSync(ancestor, includeMetadata ? { bigint: true } : undefined);
    } catch (error) {
      if (
        allowMissingFinal &&
        ancestor === absolute &&
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      )
        break;
      const detail = error instanceof Error ? error.message : String(error);
      failPath(code, label, ancestor, detail, "restore the registered control path");
    }
    if (stats.isSymbolicLink()) {
      failPath(
        code,
        label,
        ancestor,
        "symbolic-link component",
        "replace the control path with regular directories and files",
      );
    }
    if (ancestor !== absolute && !stats.isDirectory()) {
      failPath(
        code,
        label,
        ancestor,
        "non-directory path component",
        "replace the control path with regular directories and files",
      );
    }
    snapshot.push({ path: ancestor, stats });
  }
  return snapshot;
}

function revalidatePath(snapshot, label, code = "GATE", includeMetadata = false) {
  for (const expected of snapshot) {
    let actual;
    try {
      actual = lstatSync(expected.path, includeMetadata ? { bigint: true } : undefined);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      failPath(code, label, expected.path, detail, "restore the registered control path");
    }
    if (!sameStatIdentity(expected.stats, actual, includeMetadata)) {
      failPath(
        code,
        label,
        expected.path,
        "path identity changed during the operation",
        "restore the registered control path and rerun the ticket command",
      );
    }
  }
}

function canonicalReadablePath(file, label, code) {
  const candidate = resolve(file);
  try {
    const stats = lstatSync(candidate);
    if (stats.isSymbolicLink()) {
      failPath(
        code,
        label,
        candidate,
        "symbolic-link final",
        "replace the control file with a regular file",
      );
    }
    return join(realpathSync(dirname(candidate)), basename(candidate));
  } catch (error) {
    if (error instanceof TicketRunnerError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      try {
        return join(realpathSync(dirname(candidate)), basename(candidate));
      } catch {
        return candidate;
      }
    }
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, label, candidate, detail, "restore the registered control file");
  }
}

function rejectSymlinkComponents(path, label, code = "AUTH") {
  const absolute = resolve(path);
  const ancestors = [];
  let current = absolute;
  while (true) {
    ancestors.push(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const ancestor of ancestors.toReversed()) {
    let stats;
    try {
      stats = lstatSync(ancestor);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
      const detail = error instanceof Error ? error.message : String(error);
      failPath(code, label, ancestor, detail, "restore the registered control path");
    }
    if (stats.isSymbolicLink()) {
      failPath(
        code,
        label,
        ancestor,
        "symbolic-link component",
        "replace the control path with regular directories and files",
      );
    }
    if (ancestor !== absolute && !stats.isDirectory()) {
      failPath(
        code,
        label,
        ancestor,
        "non-directory path component",
        "replace the control path with regular directories and files",
      );
    }
  }
}

function canonicalControlRoot(controlRoot, code = "AUTH") {
  if (!isAbsolute(controlRoot)) {
    fail(
      code,
      "SYTUI_CONTROL_ROOT must be an absolute path",
      "set SYTUI_CONTROL_ROOT to the registered control root",
    );
  }
  const root = resolve(controlRoot);
  let rootStats;
  try {
    rootStats = lstatSync(root);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, "control root", root, detail, "restore the registered control root");
  }
  if (rootStats.isSymbolicLink()) {
    failPath(
      code,
      "control root",
      root,
      "symbolic-link final",
      "replace the control root with a regular directory",
    );
  }
  let canonicalParent;
  try {
    canonicalParent = realpathSync(dirname(root));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, "control root", root, detail, "restore the registered control root");
  }
  const canonicalCandidate = resolve(canonicalParent, basename(root));
  rejectSymlinkComponents(canonicalCandidate, "control root", code);
  let canonical;
  try {
    canonical = realpathSync(canonicalCandidate);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, "control root", root, detail, "restore the registered control root");
  }
  try {
    if (!statSync(canonical).isDirectory()) {
      failPath(
        code,
        "control root",
        canonical,
        "not a directory",
        "restore the registered control root",
      );
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, "control root", canonical, detail, "restore the registered control root");
  }
  return canonical;
}

function canonicalExistingDirectory(path, label, code = "AUTH") {
  const candidate = resolve(path);
  let canonical;
  try {
    canonical = realpathSync(candidate);
    if (!statSync(canonical).isDirectory()) {
      failPath(code, label, candidate, "not a directory", "record an existing worktree directory");
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, label, candidate, detail, "record an existing worktree directory");
  }
  return canonical;
}

function secureControlPath(controlRoot, file, label, code = "AUTH") {
  const root = canonicalControlRoot(controlRoot, code);
  const candidate = resolve(file);
  if (!pathWithin(root, candidate)) {
    fail(
      code,
      `${label} escapes the control root: ${candidate}`,
      "use a regular path contained by SYTUI_CONTROL_ROOT",
    );
  }
  rejectSymlinkComponents(candidate, label, code);
  return candidate;
}

function controlPathExists(controlRoot, file, label, code = "AUTH") {
  const candidate = secureControlPath(controlRoot, file, label, code);
  const parentSnapshot = snapshotPath(dirname(candidate), `${label} directory`, code);
  try {
    const stats = lstatSync(candidate);
    revalidatePath(parentSnapshot, `${label} directory`, code);
    return stats;
  } catch (error) {
    if (error instanceof TicketRunnerError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    const detail = error instanceof Error ? error.message : String(error);
    failPath(code, label, candidate, detail, "restore the registered control path");
  }
}

function ensureControlDirectory(controlRoot, directory, label, code = "GATE") {
  const root = canonicalControlRoot(controlRoot, code);
  const target = secureControlPath(root, directory, label, code);
  const parts = relative(root, target)
    .split(/[\\/]/u)
    .filter((part) => part.length > 0);
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    const parentSnapshot = snapshotPath(dirname(current), `${label} parent directory`, code);
    try {
      const stats = lstatSync(current);
      revalidatePath(parentSnapshot, `${label} parent directory`, code);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        failPath(
          code,
          label,
          current,
          stats.isSymbolicLink() ? "symbolic-link component" : "not a directory",
          "replace the control path with regular directories",
        );
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        if (error instanceof TicketRunnerError) throw error;
        const detail = error instanceof Error ? error.message : String(error);
        failPath(code, label, current, detail, "restore the registered control path");
      }
      revalidatePath(parentSnapshot, `${label} parent directory`, code);
      try {
        mkdirSync(current, { mode: 0o700 });
      } catch (mkdirError) {
        const detail = mkdirError instanceof Error ? mkdirError.message : String(mkdirError);
        failPath(code, label, current, detail, "create the registered control directory");
      }
      revalidatePath(parentSnapshot, `${label} parent directory`, code);
      const stats = lstatSync(current);
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        failPath(
          code,
          label,
          current,
          stats.isSymbolicLink() ? "symbolic-link component" : "not a directory",
          "replace the control path with regular directories",
        );
      }
    }
  }
  return target;
}

function createReadMemo(metrics) {
  return {
    bytes: 0,
    entries: new Map(),
    metrics: isRecord(metrics) ? metrics : null,
  };
}

function incrementReadMetric(memo, name) {
  if (memo?.metrics === null || memo?.metrics === undefined) return;
  const current = memo.metrics[name];
  if (typeof current === "number") memo.metrics[name] = current + 1;
}

function dropReadMemoEntry(memo, path) {
  const entry = memo?.entries.get(path);
  if (entry === undefined) return;
  memo.entries.delete(path);
  memo.bytes -= entry.bytes.byteLength;
}

function readValidatedBytes(file, label, controlRoot, code = "AUTH", memo) {
  let descriptor;
  let snapshot;
  let candidate = file;
  try {
    if (controlRoot !== undefined) {
      candidate = secureControlPath(controlRoot, file, label, code);
    } else {
      candidate = canonicalReadablePath(file, label, code);
    }
    const cache = controlRoot === undefined ? memo : undefined;
    const cachedEntry = cache?.entries.get(candidate);
    if (cachedEntry !== undefined) {
      if (typeof cache?.metrics?.beforeMemoHit === "function") {
        cache.metrics.beforeMemoHit(candidate);
      }
      revalidatePath(cachedEntry.snapshot, label, code, true);
      incrementReadMetric(cache, "memoHits");
      return { candidate, cached: cachedEntry };
    }
    snapshot = snapshotPath(candidate, label, code, false, cache !== undefined);
    descriptor = openSync(candidate, fsConstants.O_RDONLY | NO_FOLLOW);
    const opened = fstatSync(descriptor, cache === undefined ? undefined : { bigint: true });
    const expected = snapshot.at(-1)?.stats;
    if (expected === undefined || !sameStatIdentity(expected, opened, cache !== undefined)) {
      failPath(
        code,
        label,
        candidate,
        "file identity changed while opening",
        "restore the registered control file and rerun the ticket command",
      );
    }
    const bytes = readFileSync(descriptor);
    revalidatePath(snapshot, label, code, cache !== undefined);
    const entry = { bytes, snapshot, sha256: null };
    if (cache !== undefined && cache.bytes + bytes.byteLength <= READ_MEMO_MAX_BYTES) {
      cache.entries.set(candidate, entry);
      cache.bytes += bytes.byteLength;
    }
    incrementReadMetric(memo, "fileReads");
    return { candidate, cached: entry };
  } catch (error) {
    if (error instanceof TicketRunnerError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    fail(
      code,
      `${label} is unavailable at ${file}: ${detail}`,
      "restore the registered control file",
    );
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function readText(file, label, controlRoot, code = "AUTH", memo) {
  return readValidatedBytes(file, label, controlRoot, code, memo).cached.bytes.toString("utf8");
}

function readJson(file, label, controlRoot, code = "AUTH", memo) {
  const text = readText(file, label, controlRoot, code, memo);
  try {
    return JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(
      code,
      `${label} is malformed at ${file}: ${detail}`,
      "repair the control JSON and rerun the entry command",
    );
  }
}

function readBytes(file, label, controlRoot, code = "AUTH", memo) {
  return readValidatedBytes(file, label, controlRoot, code, memo).cached.bytes;
}

function sha256(file, label, controlRoot, code = "AUTH", memo) {
  const { cached } = readValidatedBytes(file, label, controlRoot, code, memo);
  if (cached.sha256 !== null) {
    incrementReadMetric(memo, "hashMemoHits");
    return cached.sha256;
  }
  cached.sha256 = createHash("sha256").update(cached.bytes).digest("hex");
  incrementReadMetric(memo, "hashes");
  return cached.sha256;
}

function sha256ImmutableArtifact(commit, path, context) {
  const source = context.readImmutableArtifact?.(commit, path, context.repoRoot);
  if (source !== undefined) {
    return createHash("sha256")
      .update(Buffer.isBuffer(source) ? source : Buffer.from(source))
      .digest("hex");
  }
  const result = spawnSync("git", ["show", `${commit}:${path}`], {
    cwd: context.repoRoot,
    encoding: null,
  });
  if (result.error !== undefined || result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
    const detail =
      result.error?.message ?? result.stderr?.toString().trim() ?? "unknown git failure";
    fail(
      "GATE",
      `immutable artifact ${commit}:${path} is unavailable: ${detail}`,
      "restore the pinned Git object or record a new accepted prerequisite receipt",
    );
  }
  return createHash("sha256").update(result.stdout).digest("hex");
}

function requireString(value, label, code = "AUTH") {
  if (typeof value !== "string" || value.length === 0) {
    fail(code, `${label} must be a non-empty string`, "repair the registered control data");
  }
  return value;
}

function requireSha256(value, label) {
  const hash = requireString(value, label);
  if (!SHA256_PATTERN.test(hash)) {
    fail(
      "AUTH",
      `${label} must be a lowercase SHA-256 digest`,
      "record a valid SHA-256 digest in the control data",
    );
  }
  return hash;
}

function controlFile(controlRoot, name, label) {
  const root = canonicalControlRoot(controlRoot);
  const child = name ?? label;
  if (
    typeof child !== "string" ||
    child.length === 0 ||
    isAbsolute(child) ||
    child.split(/[\\/]/u).includes("..")
  ) {
    fail(
      "AUTH",
      `${label} must be a relative path inside the control root`,
      "record a safe relative control filename",
    );
  }
  return secureControlPath(root, resolve(root, child), label);
}

function parseTicketArguments(args) {
  if (args.length !== 2 || args[0] !== "--ticket" || !TICKET_PATTERN.test(args[1] ?? "")) {
    fail(
      "AUTH",
      "ticket command requires exactly --ticket Pn-nn",
      "run with --ticket followed by a registered ticket ID",
    );
  }
  return args[1];
}

function parsePhaseArguments(args) {
  if (args.length !== 2 || args[0] !== "--phase" || !PHASE_PATTERN.test(args[1] ?? "")) {
    fail(
      "AUTH",
      "phase command requires exactly --phase Pn",
      "run with --phase followed by a registered phase ID",
    );
  }
  return args[1];
}

export function defaultCommand(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error !== undefined) {
    fail(
      "AUTH",
      `could not run ${command}: ${result.error.message}`,
      "restore the required local command and rerun",
    );
  }
  if (result.status !== 0) {
    fail(
      "AUTH",
      `${command} ${args.join(" ")} failed: ${result.stderr.trim()}`,
      "repair the registered repository state and rerun",
    );
  }
  return result.stdout;
}

function git(command, args, context) {
  return context.command("git", [command, ...args], context.repoRoot);
}

function getTicket(control, ticketId) {
  if (!Array.isArray(control.tickets)) {
    fail("AUTH", "tickets.json tickets must be an array", "repair the ticket register");
  }
  const ticket = control.tickets.find(
    (candidate) => isRecord(candidate) && candidate.ticket === ticketId,
  );
  if (!isRecord(ticket)) {
    fail(
      "AUTH",
      `ticket ${ticketId} is not registered`,
      "reserve the ticket in tickets.json before dispatch",
    );
  }
  return ticket;
}

function loadPacket(planPath, ticketId, memo) {
  const plan = readText(planPath, "PLAN.md", undefined, "AUTH", memo);
  const heading = new RegExp(`^#### ${ticketId.replace("-", "\\-")} - \\S(?:.*\\S)?$`, "m");
  const match = heading.exec(plan);
  if (match === null) {
    fail(
      "CONTRACT",
      `PLAN.md has no packet for ${ticketId}`,
      "restore the matching ticket packet before dispatch",
    );
  }
  const afterHeading = plan.slice(match.index + match[0].length);
  const nextHeading = afterHeading.search(/^#### P[0-5]-[0-9]{2} - \S(?:.*\S)?$/m);
  const packet = nextHeading === -1 ? afterHeading : afterHeading.slice(0, nextHeading);
  const artifacts = packet.match(/^- `artifacts`: (.+)$/m)?.[1];
  if (artifacts === undefined) {
    fail(
      "CONTRACT",
      `packet ${ticketId} does not declare artifacts`,
      "add the packet artifact list before dispatch",
    );
  }
  const names = [...artifacts.matchAll(/`([^`]+)`/g)].map((entry) => entry[1]);
  if (
    names.length === 0 ||
    names.some((name) => name.length === 0 || isAbsolute(name) || name.split("/").includes(".."))
  ) {
    fail(
      "CONTRACT",
      `packet ${ticketId} has an invalid artifact list`,
      "declare safe relative artifact paths in the packet",
    );
  }
  const source = packet.match(/^- `source`: (.+)$/m)?.[1];
  if (source === undefined) {
    fail(
      "CONTRACT",
      `packet ${ticketId} does not declare source scope`,
      "restore the packet source field before dispatch",
    );
  }
  return { artifacts: names, source };
}

function authoritativePlanRoster(planPath, memo) {
  const plan = readText(planPath, "PLAN.md", undefined, "AUTH", memo);
  for (const line of plan.split(/\r?\n/u)) {
    const heading = /^([ \t]{0,3})(#{1,6})[ \t]+(.+)$/u.exec(line);
    if (heading === null) continue;
    const content = heading[3];
    if (
      /^[Pp]\d/u.test(content) &&
      (heading[1] !== "" ||
        heading[2] !== "####" ||
        PLAN_TICKET_HEADING_PATTERN.exec(`#### ${content}`) === null)
    ) {
      const ticketId = /^[Pp][^ ]*/u.exec(content)?.[0] ?? content;
      fail(
        "CONTRACT",
        `PLAN.md has an invalid ticket heading ${ticketId}`,
        "use exactly #### Pn-nn - nonempty title for every ticket heading",
      );
    }
  }
  const headings = [...plan.matchAll(/^#### (P[0-5]-[0-9]{2}) - (\S(?:.*\S)?)$/gm)];
  if (headings.length === 0) {
    fail(
      "CONTRACT",
      "PLAN.md has no authoritative ticket headings",
      "restore one unique #### Pn-nn - title heading for every registered ticket",
    );
  }
  const roster = new Map();
  for (const heading of headings) {
    const ticketId = heading[1];
    const title = heading[2].trim();
    if (title.length === 0) {
      fail(
        "CONTRACT",
        `PLAN.md has an empty title for ${ticketId}`,
        "restore the canonical ticket title in the PLAN packet heading",
      );
    }
    if (roster.has(ticketId)) {
      fail(
        "CONTRACT",
        `PLAN.md contains duplicate ticket heading ${ticketId}`,
        "retain exactly one authoritative PLAN packet for each ticket ID",
      );
    }
    roster.set(ticketId, title);
  }
  return roster;
}

function validateAuthoritativeRoster(control, planPath, memo) {
  const roster = authoritativePlanRoster(planPath, memo);
  const registered = new Map();
  for (const ticket of control.tickets) {
    if (!isRecord(ticket)) continue;
    const ticketId = ticket.ticket;
    if (registered.has(ticketId)) continue;
    registered.set(ticketId, ticket);
  }
  const missing = [...roster.keys()].filter((ticketId) => !registered.has(ticketId));
  const extra = [...registered.keys()].filter((ticketId) => !roster.has(ticketId));
  if (missing.length > 0 || extra.length > 0) {
    const details = [
      missing.length > 0 ? `missing ${missing.join(", ")}` : null,
      extra.length > 0 ? `unplanned ${extra.join(", ")}` : null,
    ]
      .filter((detail) => detail !== null)
      .join("; ");
    fail(
      "AUTH",
      `tickets.json does not match the authoritative PLAN roster: ${details}`,
      "restore the exact PLAN ticket roster before dispatch",
    );
  }
  for (const [ticketId, title] of roster) {
    const ticket = registered.get(ticketId);
    if (ticket.title !== title) {
      fail(
        "AUTH",
        `ticket ${ticketId} title does not match the authoritative PLAN heading`,
        "restore the canonical ticket title from PLAN.md",
      );
    }
    if (ticket.phase !== ticketId.slice(0, 2)) {
      fail(
        "AUTH",
        `ticket ${ticketId} crosses phase authority with phase ${String(ticket.phase)}`,
        "set the ticket phase to the phase encoded by its authoritative ID",
      );
    }
  }
}

function schemaTypeMatches(value, type) {
  if (type === "null") return value === null;
  if (type === "object") return isRecord(value);
  if (type === "array") return Array.isArray(value);
  if (type === "string") return typeof value === "string";
  if (type === "boolean") return typeof value === "boolean";
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "integer") return Number.isInteger(value);
  return false;
}

function schemaPath(path, key) {
  return `${path}.${key}`;
}

function compileSchemaPattern(pattern, path) {
  try {
    return RegExp(pattern);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(
      "AUTH",
      `register schema ${path}.pattern is invalid: ${detail}`,
      "repair the regular expression in register-schema.json",
    );
  }
}

function validateSchemaDefinition(schema, path) {
  if (!isRecord(schema)) {
    fail(
      "AUTH",
      `register schema ${path} must contain schema objects`,
      "repair register-schema.json before running the ticket command",
    );
  }
  const unsupported = Object.keys(schema).filter((key) => !SUPPORTED_SCHEMA_KEYS.has(key));
  if (unsupported.length > 0) {
    fail(
      "AUTH",
      `register schema ${path} uses unsupported keyword${unsupported.length === 1 ? "" : "s"}: ${unsupported.join(", ")}`,
      "remove unsupported JSON Schema keywords and use the runner's closed validation subset",
    );
  }
  for (const metadataKey of ["$id", "$schema"]) {
    if (Object.hasOwn(schema, metadataKey) && typeof schema[metadataKey] !== "string") {
      fail(
        "AUTH",
        `register schema ${path}.${metadataKey} must be a string`,
        "record string schema metadata in register-schema.json",
      );
    }
  }
  if (Object.hasOwn(schema, "type")) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const supportedTypes = new Set([
      "array",
      "boolean",
      "integer",
      "null",
      "number",
      "object",
      "string",
    ]);
    if (
      types.length === 0 ||
      types.some((type) => typeof type !== "string") ||
      new Set(types).size !== types.length
    ) {
      fail(
        "AUTH",
        `register schema ${path}.type is invalid`,
        "record JSON Schema primitive types in register-schema.json",
      );
    }
    if (types.some((type) => !supportedTypes.has(type))) {
      fail(
        "AUTH",
        `register schema ${path}.type contains an unsupported primitive`,
        "record only JSON Schema primitive types in register-schema.json",
      );
    }
    if (types.includes("object") && schema.additionalProperties !== false) {
      fail(
        "AUTH",
        `register schema ${path} must close object properties`,
        "set additionalProperties to false and list every registered control field",
      );
    }
    if (types.includes("object") && !isRecord(schema.properties)) {
      fail(
        "AUTH",
        `register schema ${path} must declare object properties`,
        "declare every object property in register-schema.json",
      );
    }
  }
  if (Object.hasOwn(schema, "const")) {
    try {
      JSON.stringify(schema.const);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      fail(
        "AUTH",
        `register schema ${path}.const is not JSON-compatible: ${detail}`,
        "record a JSON-compatible schema constant",
      );
    }
  }
  if (Object.hasOwn(schema, "enum")) {
    if (!Array.isArray(schema.enum) || schema.enum.length === 0) {
      fail(
        "AUTH",
        `register schema ${path}.enum is invalid`,
        "record a non-empty JSON value enum in register-schema.json",
      );
    }
    const serialized = schema.enum.map((value) => JSON.stringify(value));
    if (new Set(serialized).size !== serialized.length) {
      fail(
        "AUTH",
        `register schema ${path}.enum contains duplicate values`,
        "remove duplicate values from the schema enum",
      );
    }
  }
  if (Object.hasOwn(schema, "minLength")) {
    if (!Number.isInteger(schema.minLength) || schema.minLength < 0) {
      fail(
        "AUTH",
        `register schema ${path}.minLength is invalid`,
        "record a non-negative integer string length bound",
      );
    }
  }
  if (Object.hasOwn(schema, "minItems")) {
    if (!Number.isInteger(schema.minItems) || schema.minItems < 0) {
      fail(
        "AUTH",
        `register schema ${path}.minItems is invalid`,
        "record a non-negative integer array length bound",
      );
    }
  }
  if (Object.hasOwn(schema, "uniqueItems") && typeof schema.uniqueItems !== "boolean") {
    fail(
      "AUTH",
      `register schema ${path}.uniqueItems is invalid`,
      "record uniqueItems as a boolean",
    );
  }
  if (Object.hasOwn(schema, "pattern")) {
    if (typeof schema.pattern !== "string") {
      fail(
        "AUTH",
        `register schema ${path}.pattern is invalid`,
        "record pattern as a valid regular expression string",
      );
    }
    compileSchemaPattern(schema.pattern, path);
  }
  if (Object.hasOwn(schema, "properties")) {
    if (!isRecord(schema.properties)) {
      fail(
        "AUTH",
        `register schema ${path}.properties must be an object`,
        "repair register-schema.json before running the ticket command",
      );
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      validateSchemaDefinition(child, schemaPath(`${path}.properties`, key));
    }
  }
  if (Object.hasOwn(schema, "items")) {
    validateSchemaDefinition(schema.items, `${path}.items`);
  }
  if (Object.hasOwn(schema, "additionalProperties")) {
    if (schema.additionalProperties !== false && !isRecord(schema.additionalProperties)) {
      fail(
        "AUTH",
        `register schema ${path}.additionalProperties is invalid`,
        "close objects with false or provide an inline object schema",
      );
    }
    if (isRecord(schema.additionalProperties)) {
      validateSchemaDefinition(schema.additionalProperties, `${path}.additionalProperties`);
    }
  }
  if (Object.hasOwn(schema, "required")) {
    if (
      !Array.isArray(schema.required) ||
      schema.required.some((name) => typeof name !== "string") ||
      new Set(schema.required).size !== schema.required.length
    ) {
      fail(
        "AUTH",
        `register schema ${path}.required is invalid`,
        "record required property names as a string array",
      );
    }
    if (!isRecord(schema.properties)) {
      fail(
        "AUTH",
        `register schema ${path}.required has no properties object`,
        "declare required names in the same register schema properties object",
      );
    }
    const unknownRequired = schema.required.filter(
      (name) => !Object.hasOwn(schema.properties, name),
    );
    if (unknownRequired.length > 0) {
      fail(
        "AUTH",
        `register schema ${path}.required names undeclared properties: ${unknownRequired.join(", ")}`,
        "declare every required property in the same register schema properties object",
      );
    }
  }
}

function validateAgainstSchema(value, schema, path) {
  if (!isRecord(schema)) {
    fail(
      "AUTH",
      `register schema ${path} is not an object`,
      "repair register-schema.json before running the ticket command",
    );
  }
  if (Object.hasOwn(schema, "const") && !Object.is(value, schema.const)) {
    fail(
      "AUTH",
      `${path} does not match register schema const`,
      "regenerate the control register from its declared schema version",
    );
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    fail(
      "AUTH",
      `${path} has a value outside the register schema enum`,
      "record one of the registered control values",
    );
  }
  if (Object.hasOwn(schema, "type")) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => schemaTypeMatches(value, type))) {
      fail(
        "AUTH",
        `${path} does not match register schema type`,
        "repair the control field with the type declared in register-schema.json",
      );
    }
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      fail(
        "AUTH",
        `${path} is shorter than the register schema minimum`,
        "record a non-empty registered control value",
      );
    }
    if (typeof schema.pattern === "string") {
      const expression = compileSchemaPattern(schema.pattern, path);
      if (!expression.test(value)) {
        fail(
          "AUTH",
          `${path} does not match the register schema pattern`,
          "record the canonical control identifier format",
        );
      }
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      fail(
        "AUTH",
        `${path} has fewer items than the register schema minimum`,
        "restore every required registered ticket",
      );
    }
    if (schema.uniqueItems === true) {
      const serialized = value.map((item) => JSON.stringify(item));
      if (new Set(serialized).size !== serialized.length) {
        fail(
          "AUTH",
          `${path} contains duplicate register schema items`,
          "remove duplicate control entries",
        );
      }
    }
    if (Object.hasOwn(schema, "items")) {
      value.forEach((item, index) =>
        validateAgainstSchema(item, schema.items, `${path}[${index}]`),
      );
    }
  }
  if (isRecord(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.hasOwn(value, key)) {
          fail(
            "AUTH",
            `${path} is missing required register field ${key}`,
            "restore the required control field before running the ticket command",
          );
        }
      }
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const key of Object.keys(properties)) {
      if (Object.hasOwn(value, key))
        validateAgainstSchema(value[key], properties[key], schemaPath(path, key));
    }
    for (const key of Object.keys(value)) {
      if (Object.hasOwn(properties, key)) continue;
      if (schema.additionalProperties === false) {
        fail(
          "AUTH",
          `${path} contains undeclared register field ${key}`,
          "update register-schema.json before adding control metadata",
        );
      }
      if (isRecord(schema.additionalProperties)) {
        validateAgainstSchema(value[key], schema.additionalProperties, schemaPath(path, key));
      }
    }
  }
}

function validateRegisterInvariants(control) {
  if (!Array.isArray(control.tickets)) return;
  const tickets = new Map();
  for (const ticket of control.tickets) {
    if (!isRecord(ticket)) continue;
    const ticketId = ticket.ticket;
    if (tickets.has(ticketId)) {
      fail(
        "AUTH",
        `tickets.json contains duplicate ticket ${ticketId}`,
        "retain exactly one control record for each ticket ID",
      );
    }
    tickets.set(ticketId, ticket);
    if (typeof ticketId === "string" && ticket.phase !== ticketId.slice(0, 2)) {
      fail(
        "AUTH",
        `ticket ${ticketId} phase does not match its ticket ID`,
        "repair the ticket phase field before running a phase gate",
      );
    }
    const allowedGates = REGISTER_GATE_BY_STATE[ticket.state];
    if (allowedGates === undefined || !allowedGates.includes(ticket.gate)) {
      fail(
        "AUTH",
        `ticket ${ticketId} state ${String(ticket.state)} is inconsistent with gate ${String(ticket.gate)}`,
        "align the ticket gate with its registered lifecycle state",
      );
    }
    if (Array.isArray(ticket.prerequisiteArtifacts)) {
      const prerequisites = new Set();
      for (const prerequisite of ticket.prerequisiteArtifacts) {
        if (prerequisites.has(prerequisite)) {
          fail(
            "AUTH",
            `ticket ${ticketId} lists duplicate prerequisite ${prerequisite}`,
            "retain each prerequisite artifact only once",
          );
        }
        prerequisites.add(prerequisite);
        if (prerequisite === ticketId) {
          fail(
            "AUTH",
            `ticket ${ticketId} cannot depend on itself`,
            "remove the self-referential prerequisite",
          );
        }
      }
    }
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (ticketId) => {
    if (visited.has(ticketId)) return;
    if (visiting.has(ticketId)) {
      fail(
        "AUTH",
        `ticket prerequisite cycle includes ${ticketId}`,
        "break the prerequisite cycle before running a phase gate",
      );
    }
    const ticket = tickets.get(ticketId);
    if (!isRecord(ticket)) return;
    visiting.add(ticketId);
    for (const prerequisite of ticket.prerequisiteArtifacts) {
      if (!tickets.has(prerequisite)) {
        fail(
          "AUTH",
          `ticket ${ticketId} references unknown prerequisite ${prerequisite}`,
          "register the prerequisite ticket before dispatch",
        );
      }
      visit(prerequisite);
    }
    visiting.delete(ticketId);
    visited.add(ticketId);
  };
  for (const ticketId of tickets.keys()) visit(ticketId);
  for (const ticket of tickets.values()) {
    if (ticket.handoff !== null && ticket.handoff !== undefined && !tickets.has(ticket.handoff)) {
      fail(
        "AUTH",
        `ticket ${ticket.ticket} hands off to unknown ticket ${ticket.handoff}`,
        "register the handoff target before running the ticket command",
      );
    }
  }
}

function validateExclusiveActiveAssignments(control, now) {
  const active = control.tickets.filter(
    (ticket) => isRecord(ticket) && ACTIVE_TICKET_STATES.has(ticket.state),
  );
  const tickets = new Map(
    control.tickets
      .filter((ticket) => isRecord(ticket) && typeof ticket.ticket === "string")
      .map((ticket) => [ticket.ticket, ticket]),
  );
  const reaches = (fromId, targetId) => {
    const visited = new Set();
    const pending = [fromId];
    while (pending.length > 0) {
      const currentId = pending.pop();
      if (currentId === targetId) return true;
      if (visited.has(currentId)) continue;
      visited.add(currentId);
      const current = tickets.get(currentId);
      if (!isRecord(current) || !Array.isArray(current.prerequisiteArtifacts)) continue;
      pending.push(...current.prerequisiteArtifacts);
    }
    return false;
  };
  const reachesHandoff = (fromId, targetId) => {
    const visited = new Set();
    let currentId = fromId;
    while (typeof currentId === "string" && !visited.has(currentId)) {
      if (currentId === targetId) return true;
      visited.add(currentId);
      const current = tickets.get(currentId);
      currentId = isRecord(current) && typeof current.handoff === "string" ? current.handoff : null;
    }
    return false;
  };
  const isRelatedPair = (first, second) =>
    first.handoff === second.ticket ||
    second.handoff === first.ticket ||
    reaches(first.ticket, second.ticket) ||
    reaches(second.ticket, first.ticket) ||
    reachesHandoff(first.ticket, second.ticket) ||
    reachesHandoff(second.ticket, first.ticket);
  const parsedNow = Date.parse(now);
  if (Number.isNaN(parsedNow)) {
    fail(
      "AUTH",
      `runner clock ${String(now)} is not a valid lease timestamp`,
      "set SYTUI_NOW to an ISO-8601 timestamp before dispatch",
    );
  }
  const owners = new Map();
  const worktrees = new Map();
  const scopes = new Map();
  for (const ticket of active) {
    const ticketId = requireString(ticket.ticket, "active ticket ID");
    const owner = requireString(ticket.owner, `ticket ${ticketId} owner`);
    const worktree = requireString(ticket.worktree, `ticket ${ticketId} worktree`);
    const leaseUntil = requireString(ticket.leaseUntil, `ticket ${ticketId} leaseUntil`);
    const leaseExpiry = Date.parse(leaseUntil);
    if (Number.isNaN(leaseExpiry) || parsedNow > leaseExpiry) {
      fail(
        "AUTH",
        `ticket ${ticketId} has no valid active lease through ${leaseUntil}`,
        "record a unique unexpired lease before dispatch",
      );
    }
    const ownerConflicts = owners.get(owner) ?? [];
    if (ownerConflicts.length > 0) {
      fail(
        "AUTH",
        `active lease owner ${owner} is shared by ${ownerConflicts[0]} and ${ticketId}`,
        "give each active ticket a distinct owner lease",
      );
    }
    ownerConflicts.push(ticketId);
    owners.set(owner, ownerConflicts);
    const worktreeKey = canonicalExistingDirectory(worktree, `ticket ${ticketId} worktree`);
    const worktreeConflicts = worktrees.get(worktreeKey) ?? [];
    if (worktreeConflicts.length > 0) {
      fail(
        "AUTH",
        `active worktree ${worktreeKey} is shared by ${worktreeConflicts[0]} and ${ticketId}`,
        "give each active ticket an isolated worktree",
      );
    }
    worktreeConflicts.push(ticketId);
    worktrees.set(worktreeKey, worktreeConflicts);
    if (!Array.isArray(ticket.allowedScopes) || ticket.allowedScopes.length === 0) {
      fail(
        "AUTH",
        `active ticket ${ticketId} has no exclusive scope declaration`,
        "record at least one allowed scope before dispatch",
      );
    }
    const ticketScopes = new Set(
      ticket.allowedScopes.map((scope) => requireString(scope, `ticket ${ticketId} scope`)),
    );
    for (const [otherId, otherScopes] of scopes) {
      const overlap = [...ticketScopes].find((scope) => otherScopes.has(scope));
      if (overlap !== undefined) {
        fail(
          "AUTH",
          `active scope ${overlap} overlaps between ${otherId} and ${ticketId}`,
          "sequence overlapping scope work or assign disjoint active scopes",
        );
      }
    }
    scopes.set(ticketId, ticketScopes);
  }
  for (let firstIndex = 0; firstIndex < active.length; firstIndex += 1) {
    const first = active[firstIndex];
    for (let secondIndex = firstIndex + 1; secondIndex < active.length; secondIndex += 1) {
      const second = active[secondIndex];
      if (isRelatedPair(first, second)) {
        fail(
          "AUTH",
          `active tickets ${first.ticket} and ${second.ticket} are related by prerequisite or handoff`,
          "finish the prerequisite or handoff before activating the next ticket",
        );
      }
    }
  }
}

function validateRegister(control, schema, planPath, now, memo) {
  if (schema.type !== "object") {
    fail(
      "AUTH",
      "register schema root must describe an object",
      "repair register-schema.json before running the ticket command",
    );
  }
  validateSchemaDefinition(schema, "$");
  validateAgainstSchema(control, schema, "tickets.json");
  validateRegisterInvariants(control);
  validateAuthoritativeRoster(control, planPath, memo);
  validateExclusiveActiveAssignments(control, now);
}

function loadContext(options = {}) {
  const readMemo = createReadMemo(options.readMetrics);
  const repoRoot = resolve(options.repoRoot ?? process.env.SYTUI_REPO_ROOT ?? process.cwd());
  const repoCanonicalRoot = canonicalExistingDirectory(repoRoot, "SYTUI_REPO_ROOT");
  const controlRoot = canonicalControlRoot(
    options.controlRoot ??
      process.env.SYTUI_CONTROL_ROOT ??
      "/Users/dev/Projects/SyTUI/orchestration",
    "AUTH",
  );
  const controlPath = controlFile(controlRoot, "tickets.json", "ticket register");
  const control = readJson(controlPath, "tickets.json", controlRoot, "AUTH", readMemo);
  if (!isRecord(control) || control.schemaVersion !== 1) {
    fail(
      "AUTH",
      "tickets.json has an unsupported schema version",
      "restore schemaVersion 1 control data",
    );
  }
  const authorityName = requireString(control.authority, "tickets.json authority");
  const baselineName = requireString(control.baseline, "tickets.json baseline");
  const authorityPath = controlFile(controlRoot, authorityName, "authority");
  const baselinePath = controlFile(controlRoot, baselineName, "baseline");
  const authority = readJson(authorityPath, authorityName, controlRoot, "AUTH", readMemo);
  const baseline = readJson(baselinePath, baselineName, controlRoot, "AUTH", readMemo);
  const schemaName = requireString(
    control.registerSchema ?? "register-schema.json",
    "tickets.json registerSchema",
  );
  const registerSchemaPath = controlFile(controlRoot, schemaName, "register schema");
  const schema = readJson(registerSchemaPath, schemaName, controlRoot, "AUTH", readMemo);
  if (
    !isRecord(authority) ||
    !isRecord(authority.documents) ||
    !isRecord(baseline) ||
    !isRecord(schema)
  ) {
    fail(
      "AUTH",
      "control files have an invalid top-level shape",
      "repair authority, baseline, and register schema files",
    );
  }
  const context = {
    authority,
    baseline,
    command: options.command ?? defaultCommand,
    commitAncestryMemo: new Map(),
    control,
    controlRoot,
    now: options.now ?? process.env.SYTUI_NOW ?? new Date().toISOString(),
    pathProbe: options.pathProbe,
    repoCanonicalRoot,
    repoRoot,
    isCommitAncestor: options.isCommitAncestor,
    readImmutableArtifact: options.readImmutableArtifact,
    readMemo,
    schema,
    spawn: options.spawn ?? spawnSync,
  };
  validateCurrentAuthority(context);
  validateRegister(control, schema, authority.documents.plan.path, context.now, readMemo);
  return context;
}

function bootstrapDocumentSource(options, context) {
  if (isRecord(context?.authority?.documents)) return context.authority.documents;
  if (isRecord(options.authorityDocuments)) return options.authorityDocuments;
  const authorityRoot =
    options.authorityRoot ?? process.env.SYTUI_AUTHORITY_ROOT ?? "/Users/dev/Projects/SyTUI";
  if (typeof authorityRoot !== "string" || authorityRoot.length === 0) {
    fail(
      "AUTH",
      "SYTUI_AUTHORITY_ROOT must be a non-empty path",
      "set SYTUI_AUTHORITY_ROOT to the authority document directory",
    );
  }
  return {
    plan: { path: join(authorityRoot, "PLAN.md") },
    sytuiAgents: { path: join(authorityRoot, "AGENTS.md") },
    tech: { path: join(authorityRoot, "TECH.md") },
  };
}

function bootstrapDocuments(options, context, memo) {
  const source = bootstrapDocumentSource(options, context);
  const documents = [];
  for (const [name, value] of Object.entries(source)) {
    if (!isRecord(value)) {
      fail(
        "AUTH",
        `bootstrap authority document ${name} must be an object`,
        "record authority document paths before creating the bootstrap receipt",
      );
    }
    const path = requireString(value.path, `bootstrap authority document ${name} path`);
    const expected = Object.hasOwn(value, "sha256")
      ? requireSha256(value.sha256, `bootstrap authority document ${name} sha256`)
      : null;
    if (expected === null && name !== "tech" && name !== "plan" && name !== "sytuiAgents") continue;
    const canonicalPath = canonicalReadablePath(
      path,
      `bootstrap authority document ${name}`,
      "AUTH",
    );
    const actual = sha256(
      canonicalPath,
      `bootstrap authority document ${name}`,
      undefined,
      "AUTH",
      memo,
    );
    if (expected !== null && actual !== expected) {
      fail(
        "AUTH",
        `bootstrap authority document ${name} hash is stale`,
        "refresh the authority snapshot before creating the bootstrap receipt",
      );
    }
    documents.push({ name, path: canonicalPath, sha256: actual });
  }
  const names = new Set(documents.map((document) => document.name));
  for (const required of ["tech", "plan"]) {
    if (!names.has(required)) {
      fail(
        "AUTH",
        `bootstrap authority document ${required} is missing`,
        "provide both TECH.md and PLAN.md authority documents",
      );
    }
  }
  return documents.toSorted((left, right) => left.name.localeCompare(right.name));
}

function bootstrapProof(options = {}) {
  const context = isRecord(options.context) ? options.context : null;
  const readMemo = context?.readMemo ?? createReadMemo();
  const repoRoot = resolve(options.repoRoot ?? context?.repoRoot ?? process.cwd());
  const repoCanonicalRoot =
    context?.repoCanonicalRoot ?? canonicalExistingDirectory(repoRoot, "SYTUI_REPO_ROOT");
  const command = options.command ?? context?.command ?? defaultCommand;
  const proofContext = { command, repoRoot };
  const gitRoot = requireString(
    git("rev-parse", ["--show-toplevel"], proofContext).trim(),
    "Git repository root",
    "AUTH",
  );
  const canonicalGitRoot = canonicalExistingDirectory(gitRoot, "Git repository root", "AUTH");
  if (canonicalGitRoot !== repoCanonicalRoot) {
    fail(
      "AUTH",
      `Git repository root is ${canonicalGitRoot}, not ${repoCanonicalRoot}`,
      "run the bootstrap proof from the registered repository worktree",
    );
  }
  const branch = requireString(
    git("branch", ["--show-current"], proofContext).trim(),
    "Git branch",
    "AUTH",
  );
  const head = requireString(git("rev-parse", ["HEAD"], proofContext).trim(), "Git HEAD", "AUTH");
  if (!COMMIT_PATTERN.test(head)) {
    fail(
      "AUTH",
      "Git HEAD must be a lowercase 40-character commit",
      "record the full current commit before creating the bootstrap receipt",
    );
  }
  const authority = Object.fromEntries(
    bootstrapDocuments(options, context, readMemo).map((document) => [
      documentKey(document.name),
      document.sha256,
    ]),
  );
  return { authority, branch, head, repoRoot: canonicalGitRoot };
}

export function createBootstrapReceipt(options = {}) {
  const proof = bootstrapProof(options);
  return {
    authority: proof.authority,
    branch: proof.branch,
    head: proof.head,
    repoRoot: proof.repoRoot,
    schemaVersion: CURRENT_RECEIPT_SCHEMA_VERSION,
    status: "passed",
    ticket: "P0-00",
  };
}

function canonicalBootstrapReceipt(receipt) {
  return JSON.stringify({
    authority: receipt.authority,
    branch: receipt.branch,
    head: receipt.head,
    repoRoot: receipt.repoRoot,
    schemaVersion: receipt.schemaVersion,
    status: receipt.status,
    ticket: receipt.ticket,
  });
}

export function validateBootstrapReceipt(receipt, options = {}) {
  if (!isRecord(receipt)) {
    fail("GATE", "P0-00 bootstrap receipt must be an object", "regenerate the bootstrap receipt");
  }
  const keys = Object.keys(receipt).toSorted();
  const expectedKeys = [
    "authority",
    "branch",
    "head",
    "repoRoot",
    "schemaVersion",
    "status",
    "ticket",
  ];
  if (JSON.stringify(keys) !== JSON.stringify(expectedKeys)) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has an unexpected field set",
      "regenerate the schema-v2 bootstrap receipt without extra metadata",
    );
  }
  if (receipt.schemaVersion !== CURRENT_RECEIPT_SCHEMA_VERSION) {
    fail(
      "GATE",
      `P0-00 bootstrap receipt has unsupported schema version ${String(receipt.schemaVersion)}`,
      "regenerate the bootstrap receipt with schema version 2",
    );
  }
  if (receipt.ticket !== "P0-00" || receipt.status !== "passed") {
    fail(
      "GATE",
      "P0-00 bootstrap receipt is not a passed P0-00 receipt",
      "regenerate the bootstrap receipt for P0-00",
    );
  }
  const proof = bootstrapProof(options);
  if (receipt.repoRoot !== proof.repoRoot) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has a stale repository root",
      "regenerate the bootstrap receipt from the registered worktree",
    );
  }
  if (receipt.branch !== proof.branch) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has a stale branch",
      "regenerate the bootstrap receipt on the registered branch",
    );
  }
  if (receipt.head !== proof.head) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has a stale HEAD",
      "regenerate the bootstrap receipt at the current commit",
    );
  }
  if (!isRecord(receipt.authority)) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has no authority hashes",
      "regenerate the bootstrap receipt from the current authority documents",
    );
  }
  const authorityKeys = Object.keys(receipt.authority).toSorted();
  const expectedAuthorityKeys = Object.keys(proof.authority).toSorted();
  if (JSON.stringify(authorityKeys) !== JSON.stringify(expectedAuthorityKeys)) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt has an incomplete authority hash set",
      "regenerate the bootstrap receipt with the current authority documents",
    );
  }
  for (const [name, expected] of Object.entries(proof.authority)) {
    const actual = receipt.authority[name];
    if (typeof actual !== "string" || !SHA256_PATTERN.test(actual) || actual !== expected) {
      fail(
        "GATE",
        `P0-00 bootstrap receipt has a stale ${name} authority hash`,
        "regenerate the bootstrap receipt from the current authority documents",
      );
    }
  }
  return receipt;
}

function documentKey(name) {
  return name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`;
}

function receiptSchemaVersion(entry, ticketId) {
  if (!Object.hasOwn(entry, "schemaVersion")) return LEGACY_RECEIPT_SCHEMA_VERSION;
  if (
    entry.schemaVersion !== LEGACY_RECEIPT_SCHEMA_VERSION &&
    entry.schemaVersion !== CURRENT_RECEIPT_SCHEMA_VERSION
  ) {
    fail(
      "GATE",
      `${ticketId} entry.json has unsupported receipt schema version ${String(entry.schemaVersion)}`,
      "migrate the receipt to schema version 2 before consuming its artifacts",
    );
  }
  return entry.schemaVersion;
}

function entryAuthorityHash(authority, name, ticketId) {
  const canonicalKey = documentKey(name);
  const legacyKey = name;
  const canonical = Object.hasOwn(authority, canonicalKey)
    ? requireSha256(authority[canonicalKey], `${ticketId} entry authority ${canonicalKey}`)
    : null;
  const legacy = Object.hasOwn(authority, legacyKey)
    ? requireSha256(authority[legacyKey], `${ticketId} entry authority ${legacyKey}`)
    : null;
  if (canonical === null && legacy === null) {
    fail(
      "GATE",
      `${ticketId} entry.json has no ${canonicalKey} authority hash`,
      "regenerate the receipt with the current authority document hashes",
    );
  }
  if (canonical !== null && legacy !== null && canonical !== legacy) {
    fail(
      "GATE",
      `${ticketId} entry.json has conflicting ${canonicalKey} and ${legacyKey} authority hashes`,
      "remove the stale authority alias and regenerate the receipt",
    );
  }
  return canonical ?? legacy;
}

function validateCurrentAuthority(context) {
  const documents = context.authority.documents;
  for (const [name, document] of Object.entries(documents)) {
    if (!isRecord(document)) {
      fail("AUTH", `authority document ${name} must be an object`, "repair authority.json");
    }
    const path = requireString(document.path, `authority document ${name} path`);
    if (!Object.hasOwn(document, "sha256")) continue;
    const expectedHash = requireSha256(document.sha256, `authority document ${name} sha256`);
    const actualHash = sha256(
      path,
      `authority document ${name}`,
      undefined,
      "AUTH",
      context.readMemo,
    );
    if (actualHash !== expectedHash) {
      fail(
        "AUTH",
        `authority document ${name} hash is stale`,
        "refresh authority hashes and ticket reservations before dispatch",
      );
    }
  }
}

function validateAuthority(ticket, context) {
  validateCurrentAuthority(context);
  const documents = context.authority.documents;
  for (const [name, document] of Object.entries(documents)) {
    if (!isRecord(document)) {
      fail("AUTH", `authority document ${name} must be an object`, "repair authority.json");
    }
    if (!Object.hasOwn(document, "sha256")) continue;
    const actualHash = sha256(
      requireString(document.path, `authority document ${name} path`),
      `authority document ${name}`,
      undefined,
      "AUTH",
      context.readMemo,
    );
    if (!isRecord(ticket.authority)) {
      fail(
        "AUTH",
        `ticket ${ticket.ticket} authority must be an object`,
        "repair the ticket authority record",
      );
    }
    const ticketHash = requireSha256(
      ticket.authority[documentKey(name)],
      `ticket ${ticket.ticket} ${documentKey(name)}`,
    );
    if (ticketHash !== actualHash) {
      fail(
        "AUTH",
        `ticket ${ticket.ticket} has a stale ${name} authority hash`,
        "re-reserve the ticket with the current authority hashes",
      );
    }
  }
}

function validateLease(ticket, context) {
  if (ticket.leaseUntil === null) return;
  const lease = requireString(ticket.leaseUntil, `ticket ${ticket.ticket} leaseUntil`);
  const expiresAt = Date.parse(lease);
  const now = Date.parse(context.now);
  if (Number.isNaN(expiresAt) || Number.isNaN(now)) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} has an invalid lease timestamp`,
      "record ISO-8601 lease and clock values",
    );
  }
  if (now > expiresAt) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} lease expired at ${lease}`,
      "renew the exclusive lease before dispatch",
    );
  }
}

function validateRepository(ticket, context) {
  const registeredWorktree = requireString(ticket.worktree, `ticket ${ticket.ticket} worktree`);
  const canonicalWorktree = canonicalExistingDirectory(
    registeredWorktree,
    `ticket ${ticket.ticket} worktree`,
  );
  if (canonicalWorktree !== context.repoCanonicalRoot) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} is registered to ${registeredWorktree}, not ${context.repoRoot}`,
      "enter the registered worktree before dispatch",
    );
  }
  const expectedBranch = requireString(
    ticket.authority?.branch,
    `ticket ${ticket.ticket} authority branch`,
  );
  const branch = git("branch", ["--show-current"], context).trim();
  if (branch !== expectedBranch) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} requires branch ${expectedBranch}, found ${branch}`,
      "switch to the registered branch before dispatch",
    );
  }
  const baseCommit = requireString(ticket.baseCommit, `ticket ${ticket.ticket} baseCommit`);
  if (!COMMIT_PATTERN.test(baseCommit)) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} baseCommit is invalid`,
      "record the full base commit hash",
    );
  }
  const mergeBase = git("merge-base", ["HEAD", baseCommit], context).trim();
  if (mergeBase !== baseCommit) {
    fail(
      "AUTH",
      `ticket ${ticket.ticket} no longer descends from ${baseCommit}`,
      "recreate the worktree from the registered base commit",
    );
  }
}

function validatePrerequisiteArtifacts(ticket, context) {
  if (!Array.isArray(ticket.prerequisiteArtifacts)) {
    fail(
      "DEP",
      `ticket ${ticket.ticket} prerequisiteArtifacts must be an array`,
      "repair the ticket register",
    );
  }
  for (const prerequisiteId of ticket.prerequisiteArtifacts) {
    if (typeof prerequisiteId !== "string") {
      fail(
        "DEP",
        `ticket ${ticket.ticket} has an invalid prerequisite`,
        "repair the prerequisite list",
      );
    }
    const prerequisite = getTicket(context.control, prerequisiteId);
    if (prerequisite.state !== "accepted") {
      fail(
        "DEP",
        `prerequisite ${prerequisiteId} is ${prerequisite.state}, not accepted`,
        "wait for accepted prerequisite evidence",
      );
    }
    try {
      validateArtifactDirectory(prerequisiteId, context);
    } catch (error) {
      if (error instanceof TicketRunnerError) {
        fail(
          "DEP",
          `prerequisite ${prerequisiteId} artifact receipt is invalid: ${error.message}`,
          "repair the accepted prerequisite artifacts before dispatch",
        );
      }
      throw error;
    }
  }
}

function matchesDeclaredSourcePath(path, source) {
  const paths = [...source.matchAll(/`([^`]+)`/g)].map((entry) => entry[1]);
  return paths.some((allowed) => {
    if (allowed.endsWith("/**")) return path.startsWith(allowed.slice(0, -2));
    if (allowed.includes("*")) {
      const expression = new RegExp(
        `^${allowed.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*")}(?:/.*)?$`,
      );
      return expression.test(path);
    }
    return path === allowed;
  });
}

function allowedSourcePath(path, source) {
  if (
    source.includes("root workspace manifests/scripts") &&
    (path.startsWith("scripts/") || !path.includes("/"))
  )
    return true;
  return matchesDeclaredSourcePath(path, source);
}

function runnerRepairPaths(ticket) {
  if (ticket.runnerRepairPaths === undefined) return [];
  if (!Array.isArray(ticket.runnerRepairPaths)) {
    fail(
      "SCOPE",
      `ticket ${ticket.ticket} runnerRepairPaths must be an array`,
      "record only the exact runner repair paths authorized for this ticket",
    );
  }
  const permitted = new Set([
    "scripts/sytui/ticket-runner.mjs",
    "scripts/sytui/ticket-runner.test.mjs",
  ]);
  for (const path of ticket.runnerRepairPaths) {
    if (typeof path !== "string" || !permitted.has(path)) {
      fail(
        "SCOPE",
        `ticket ${ticket.ticket} has an unauthorized runner repair path`,
        "record only the exact runner repair paths authorized for this ticket",
      );
    }
  }
  return ticket.runnerRepairPaths;
}

function validateScope(ticket, packet, context) {
  if (
    !Array.isArray(ticket.allowedScopes) ||
    ticket.allowedScopes.length === 0 ||
    ticket.allowedScopes.some((scope) => typeof scope !== "string")
  ) {
    fail(
      "SCOPE",
      `ticket ${ticket.ticket} has no valid allowed scopes`,
      "record the ticket scope before dispatch",
    );
  }
  const changed = git("diff", ["--name-only", ticket.baseCommit], context)
    .split("\n")
    .filter((path) => path.length > 0);
  const repairs = runnerRepairPaths(ticket);
  const forbidden = changed.filter(
    (path) => !allowedSourcePath(path, packet.source) && !repairs.includes(path),
  );
  if (forbidden.length > 0) {
    fail(
      "SCOPE",
      `ticket ${ticket.ticket} changes paths outside its packet scope: ${forbidden.join(", ")}`,
      "revert the out-of-scope files or repair the ticket packet",
    );
  }
}

function validateTicketForEntry(ticketId, context) {
  const ticket = getTicket(context.control, ticketId);
  if (ticket.phase !== ticketId.slice(0, 2)) {
    fail(
      "AUTH",
      `ticket ${ticketId} phase does not match its ticket ID`,
      "repair the ticket phase field",
    );
  }
  if (!["reserved", "in_progress", "review"].includes(ticket.state)) {
    fail(
      "AUTH",
      `ticket ${ticketId} is ${ticket.state} and cannot be dispatched`,
      "reserve an eligible ticket before dispatch",
    );
  }
  validateAuthority(ticket, context);
  validateLease(ticket, context);
  validateRepository(ticket, context);
  validatePrerequisiteArtifacts(ticket, context);
  const packet = loadPacket(context.authority.documents.plan.path, ticketId, context.readMemo);
  validateScope(ticket, packet, context);
  return { packet, ticket };
}

function artifactDirectory(ticketId, context) {
  return secureControlPath(
    context.controlRoot,
    join(context.controlRoot, "artifacts", ticketId),
    `${ticketId} artifact directory`,
    "GATE",
  );
}

function verifyPathBeforeOperation(snapshot, label, code, pathProbe) {
  if (typeof pathProbe === "function") pathProbe({ label, path: snapshot.at(-1)?.path });
  revalidatePath(snapshot, label, code);
}

function writeArtifact(controlRoot, file, value, label = "artifact", pathProbe, memo) {
  const target = secureControlPath(controlRoot, file, label, "GATE");
  dropReadMemoEntry(memo, target);
  ensureControlDirectory(controlRoot, dirname(target), `${label} directory`, "GATE");
  const parentSnapshot = snapshotPath(dirname(target), `${label} directory`, "GATE");
  const existing = controlPathExists(controlRoot, target, label, "GATE");
  if (existing !== null && !existing.isFile()) {
    fail(
      "GATE",
      `${label} is not a regular file: ${target}`,
      "replace the artifact with a regular file",
    );
  }
  const temporary = join(
    dirname(target),
    `.${basename(target)}.${process.pid}.${artifactWriteSequence++}.tmp`,
  );
  secureControlPath(controlRoot, temporary, `${label} temporary file`, "GATE");
  let descriptor;
  try {
    verifyPathBeforeOperation(parentSnapshot, `${label} directory`, "GATE", pathProbe);
    descriptor = openSync(
      temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | NO_FOLLOW,
      0o600,
    );
    verifyPathBeforeOperation(parentSnapshot, `${label} directory`, "GATE", pathProbe);
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(descriptor, bytes, offset);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    verifyPathBeforeOperation(parentSnapshot, `${label} directory`, "GATE", pathProbe);
    const finalEntry = controlPathExists(controlRoot, target, label, "GATE");
    if (finalEntry !== null && !finalEntry.isFile()) {
      fail(
        "GATE",
        `${label} is not a regular file: ${target}`,
        "replace the artifact with a regular file",
      );
    }
    verifyPathBeforeOperation(parentSnapshot, `${label} directory`, "GATE", pathProbe);
    const finalBeforeRename = controlPathExists(controlRoot, target, label, "GATE");
    if (finalBeforeRename !== null && !finalBeforeRename.isFile()) {
      fail(
        "GATE",
        `${label} is not a regular file: ${target}`,
        "replace the artifact with a regular file",
      );
    }
    renameSync(temporary, target);
    revalidatePath(parentSnapshot, `${label} directory`, "GATE");
  } catch (error) {
    if (descriptor !== undefined) closeSync(descriptor);
    try {
      revalidatePath(parentSnapshot, `${label} directory`, "GATE");
      unlinkSync(temporary);
    } catch (unlinkError) {
      if (
        !(unlinkError instanceof TicketRunnerError) &&
        !(unlinkError instanceof Error && "code" in unlinkError && unlinkError.code === "ENOENT")
      )
        throw unlinkError;
    }
    if (error instanceof TicketRunnerError) throw error;
    const detail = error instanceof Error ? error.message : String(error);
    fail(
      "GATE",
      `could not atomically write ${label} at ${target}: ${detail}`,
      "restore a writable control-plane artifact path",
    );
  }
}

function gitDiff(ticket, context) {
  const diff = git("diff", ["--binary", ticket.baseCommit], context);
  return diff.length === 0 || diff.endsWith("\n") ? diff : `${diff}\n`;
}

function writeCommonArtifacts(ticket, packet, context, commandName, result) {
  const directory = artifactDirectory(ticket.ticket, context);
  ensureControlDirectory(
    context.controlRoot,
    directory,
    `${ticket.ticket} artifact directory`,
    "GATE",
  );
  const entry = {
    authority: Object.fromEntries(
      Object.entries(context.authority.documents).map(([name, document]) => [
        documentKey(name),
        document.sha256,
      ]),
    ),
    baseCommit: ticket.baseCommit,
    branch: ticket.authority.branch,
    implementationCommit: ticket.implementationCommit ?? null,
    packetArtifacts: packet.artifacts,
    schemaVersion: CURRENT_RECEIPT_SCHEMA_VERSION,
    ticket: ticket.ticket,
    worktree: context.repoCanonicalRoot,
  };
  writeArtifact(
    context.controlRoot,
    join(directory, "entry.json"),
    `${JSON.stringify(entry, null, 2)}\n`,
    `${ticket.ticket} entry`,
    context.pathProbe,
    context.readMemo,
  );
  writeArtifact(
    context.controlRoot,
    join(directory, "commands.txt"),
    `npm run sytui:${commandName} -- --ticket ${ticket.ticket}\n`,
    `${ticket.ticket} commands`,
    context.pathProbe,
    context.readMemo,
  );
  writeArtifact(
    context.controlRoot,
    join(directory, "handoff.md"),
    `# ${ticket.ticket} runner handoff\n\nStatus: ${result.status}\nBase commit: ${ticket.baseCommit}\n`,
    `${ticket.ticket} handoff`,
    context.pathProbe,
    context.readMemo,
  );
  const diff = gitDiff(ticket, context);
  writeArtifact(
    context.controlRoot,
    join(directory, diff.length > 0 ? "diff.patch" : "diff.txt"),
    diff.length > 0 ? diff : "no diff\n",
    `${ticket.ticket} diff`,
    context.pathProbe,
    context.readMemo,
  );
  const packetDigests = {};
  if (ticket.ticket === "P0-00") {
    if (!isRecord(result.focused) || typeof result.focused.output !== "string") {
      fail(
        "GATE",
        "P0-00 focused proof has no output",
        "rerun the P0-00 focused bootstrap proof before writing its artifacts",
      );
    }
    let receipt;
    try {
      receipt = JSON.parse(result.focused.output);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      fail(
        "GATE",
        `P0-00 focused proof output is malformed: ${detail}`,
        "rerun the P0-00 focused bootstrap proof before writing its artifacts",
      );
    }
    validateBootstrapReceipt(receipt, { context });
    const output = canonicalBootstrapReceipt(receipt);
    if (output !== result.focused.output) {
      fail(
        "GATE",
        "P0-00 focused proof output is not canonical",
        "rerun the P0-00 focused bootstrap proof without formatting changes",
      );
    }
    const bootstrapPath = writeBootstrapArtifact(ticket, packet, context, receipt);
    packetDigests["bootstrap.json"] = artifactDigest(
      bootstrapPath,
      context.controlRoot,
      context.readMemo,
    );
  }
  const commonDigests = Object.fromEntries(
    [
      ...COMMON_ARTIFACTS.filter((name) => name !== RECEIPT_ARTIFACT),
      diff.length > 0 ? "diff.patch" : "diff.txt",
    ].map((name) => [
      name,
      artifactDigest(join(directory, name), context.controlRoot, context.readMemo),
    ]),
  );
  writeArtifact(
    context.controlRoot,
    join(directory, "result.json"),
    `${JSON.stringify({ ...result, artifactDigests: { ...result.artifactDigests, ...commonDigests, ...packetDigests } }, null, 2)}\n`,
    `${ticket.ticket} result`,
    context.pathProbe,
    context.readMemo,
  );
}

function artifactDigest(file, controlRoot, memo) {
  const stats =
    controlRoot === undefined
      ? (() => {
          try {
            return lstatSync(file);
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
            throw error;
          }
        })()
      : controlPathExists(controlRoot, file, "artifact", "GATE");
  if (stats === null) {
    fail(
      "GATE",
      `required artifact is missing: ${file}`,
      "write the named artifact before running sytui:artifacts",
    );
  }
  if (stats.isSymbolicLink()) {
    fail(
      "GATE",
      `required artifact is a symlink: ${file}`,
      "replace the artifact with a regular file or deterministic directory",
    );
  }
  if (stats.isDirectory()) return directoryDigest(file, controlRoot);
  if (!stats.isFile()) {
    fail(
      "GATE",
      `required artifact is not a regular file or directory: ${file}`,
      "replace the artifact with a regular file or deterministic directory",
    );
  }
  return sha256(
    file,
    "artifact",
    controlRoot,
    "GATE",
    controlRoot === undefined ? undefined : memo,
  );
}

function directoryDigest(directory, controlRoot) {
  const hash = createHash("sha256");
  const visit = (current, prefix) => {
    if (controlRoot !== undefined) {
      secureControlPath(controlRoot, current, "directory artifact", "GATE");
    }
    const snapshot = snapshotPath(current, "directory artifact", "GATE");
    const entries = readdirSync(current, { withFileTypes: true }).toSorted((left, right) =>
      left.name.localeCompare(right.name),
    );
    revalidatePath(snapshot, "directory artifact", "GATE");
    for (const entry of entries) {
      const relativePath = prefix.length === 0 ? entry.name : `${prefix}/${entry.name}`;
      const entryPath = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        fail(
          "GATE",
          `directory artifact contains a symlink: ${entryPath}`,
          "replace directory artifact symlinks with deterministic regular files",
        );
      }
      if (entry.isDirectory()) {
        visit(entryPath, relativePath);
        continue;
      }
      if (!entry.isFile()) {
        fail(
          "GATE",
          `directory artifact contains a non-regular entry: ${entryPath}`,
          "replace special directory entries with deterministic regular files",
        );
      }
      hash.update(relativePath, "utf8");
      hash.update("\0", "utf8");
      hash.update(readBytes(entryPath, "directory artifact", controlRoot, "GATE"));
      hash.update("\0", "utf8");
    }
  };
  visit(directory, "");
  return hash.digest("hex");
}

function immutableArtifactSources(ticketId, directory, result, context, ticket) {
  const sidecar = join(directory, "immutable-sources.json");
  if (
    controlPathExists(
      context.controlRoot,
      sidecar,
      `${ticketId} immutable artifact sources`,
      "GATE",
    ) === null
  ) {
    if (result.artifactSources === undefined) return undefined;
    if (!isRecord(result.artifactSources)) {
      fail(
        "GATE",
        `${ticketId} result artifactSources must be an object`,
        "record immutable artifact sources in a closed object",
      );
    }
    for (const name of Object.keys(result.artifactSources)) {
      immutableArtifactSource(result.artifactSources, name, ticket, ticketId, context);
    }
    return result.artifactSources;
  }
  const value = readJson(
    sidecar,
    `${ticketId} immutable artifact sources`,
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  if (
    !isRecord(value) ||
    value.ticket !== ticketId ||
    typeof value.receiptSha256 !== "string" ||
    value.receiptSha256 !==
      sha256(
        join(directory, RECEIPT_ARTIFACT),
        `${ticketId} result`,
        context.controlRoot,
        "GATE",
        context.readMemo,
      ) ||
    !isRecord(value.artifacts)
  ) {
    fail(
      "GATE",
      `${ticketId} immutable artifact source sidecar is not bound to its receipt`,
      "recreate immutable-sources.json from the unchanged accepted result.json",
    );
  }
  for (const name of Object.keys(value.artifacts)) {
    immutableArtifactSource(value.artifacts, name, ticket, ticketId, context);
  }
  return value.artifacts;
}

function commitIsAncestor(ancestor, descendant, context, ticketId) {
  if (ancestor === descendant) return true;
  const key = `${ancestor}:${descendant}`;
  const cached = context.commitAncestryMemo?.get(key);
  if (cached !== undefined) return cached;
  let result;
  if (typeof context.isCommitAncestor === "function") {
    result = context.isCommitAncestor(ancestor, descendant);
  } else {
    const environment = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([environmentKey]) => !GIT_ANCESTRY_OVERRIDE_KEYS.includes(environmentKey),
        ),
      ),
      GIT_NO_REPLACE_OBJECTS: "1",
    };
    const command = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: context.repoCanonicalRoot ?? context.repoRoot,
      encoding: "utf8",
      env: environment,
    });
    if (command.error !== undefined) {
      fail(
        "GATE",
        `${ticketId} could not verify immutable commit ancestry: ${command.error.message}`,
        "restore the registered Git repository before consuming immutable artifacts",
      );
    }
    result = command.status === 0;
  }
  if (typeof result !== "boolean") {
    fail(
      "GATE",
      `${ticketId} immutable commit ancestry verifier returned a non-boolean result`,
      "provide a deterministic commit ancestry verifier",
    );
  }
  context.commitAncestryMemo?.set(key, result);
  return result;
}

function authorizedImmutableCommits(ticket, ticketId, context) {
  const implementationCommit = requireString(
    ticket.implementationCommit,
    `ticket ${ticketId} implementationCommit`,
    "GATE",
  );
  if (!COMMIT_PATTERN.test(implementationCommit)) {
    fail(
      "GATE",
      `${ticketId} ticket has an invalid implementation commit`,
      "record a full accepted implementation commit before consuming its artifacts",
    );
  }
  const ancestry = [];
  if (Object.hasOwn(ticket, "priorImplementationCommit")) {
    ancestry.push({
      commit: requireString(
        ticket.priorImplementationCommit,
        `ticket ${ticketId} priorImplementationCommit`,
        "GATE",
      ),
      label: "prior implementation",
    });
  }
  if (Object.hasOwn(ticket, "coordinatorPrerequisiteCommits")) {
    if (!Array.isArray(ticket.coordinatorPrerequisiteCommits)) {
      fail(
        "GATE",
        `${ticketId} coordinatorPrerequisiteCommits must be an array`,
        "record full authorized prerequisite commits",
      );
    }
    ancestry.push(
      ...ticket.coordinatorPrerequisiteCommits.map((commit) => ({
        commit,
        label: "coordinator prerequisite",
      })),
    );
  }
  if (ancestry.length > MAX_AUTHORIZED_ANCESTRY_COMMITS) {
    fail(
      "GATE",
      `${ticketId} declares too many authorized ancestry commits`,
      `record at most ${MAX_AUTHORIZED_ANCESTRY_COMMITS} bounded ancestors of implementationCommit`,
    );
  }
  const allowed = new Set([implementationCommit]);
  for (const { commit, label } of ancestry) {
    if (typeof commit !== "string" || !COMMIT_PATTERN.test(commit)) {
      fail(
        "GATE",
        `${ticketId} has an invalid ${label} commit`,
        "record a full authorized prerequisite commit",
      );
    }
    if (!commitIsAncestor(commit, implementationCommit, context, ticketId)) {
      fail(
        "GATE",
        `${ticketId} ${label} commit ${commit} is not an ancestor of implementationCommit ${implementationCommit}`,
        "record only accepted implementationCommit or a bounded reachable ancestor",
      );
    }
    allowed.add(commit);
  }
  return allowed;
}

function immutableArtifactSource(sources, name, ticket, ticketId, context) {
  if (!isRecord(sources) || !Object.hasOwn(sources, name)) {
    return null;
  }
  const source = sources[name];
  if (
    !isRecord(source) ||
    typeof source.commit !== "string" ||
    !COMMIT_PATTERN.test(source.commit) ||
    typeof source.path !== "string" ||
    source.path !== name ||
    isAbsolute(source.path) ||
    source.path.split(/[\\/]/u).includes("..")
  ) {
    fail(
      "GATE",
      `${name} has an invalid immutable artifact source`,
      "record a full commit and the exact registered repository artifact path",
    );
  }
  if (!authorizedImmutableCommits(ticket, ticketId, context).has(source.commit)) {
    fail(
      "GATE",
      `${ticketId} immutable artifact ${name} is sourced from unrelated commit ${source.commit}`,
      "bind every immutable source to implementationCommit or an explicit authorized commit relation",
    );
  }
  return { commit: source.commit, path: source.path };
}

function repositoryArtifactRoot(ticket) {
  if (!Object.hasOwn(ticket, "repositoryArtifactRoot")) return null;
  const root = ticket.repositoryArtifactRoot;
  if (
    typeof root !== "string" ||
    root.length === 0 ||
    isAbsolute(root) ||
    root.split(/[\\/]/u).includes("..")
  ) {
    fail(
      "CONTRACT",
      `${ticket.ticket} repositoryArtifactRoot is invalid`,
      "record a non-empty repository-relative artifact root without parent traversal",
    );
  }
  return root;
}

function artifactPath(ticket, packet, name, context) {
  const declaredRepositoryPath = matchesDeclaredSourcePath(name, packet.source) ? name : null;
  const configuredRoot = declaredRepositoryPath === null ? repositoryArtifactRoot(ticket) : null;
  const repositoryArtifact =
    declaredRepositoryPath ?? (configuredRoot === null ? null : join(configuredRoot, name));
  const repositoryOutput = repositoryArtifact !== null;
  const root = repositoryOutput ? context.repoRoot : artifactDirectory(ticket.ticket, context);
  const artifactName = repositoryArtifact ?? name;
  const file = resolve(root, artifactName);
  if (!repositoryOutput) {
    return secureControlPath(
      context.controlRoot,
      file,
      `${ticket.ticket} artifact ${name}`,
      "GATE",
    );
  }
  const rootPath = resolve(root);
  const pathWithinRoot = relative(rootPath, file);
  if (
    pathWithinRoot === "" ||
    pathWithinRoot === ".." ||
    pathWithinRoot.startsWith(`..${process.platform === "win32" ? "\\\\" : "/"}`) ||
    isAbsolute(pathWithinRoot)
  ) {
    fail(
      "CONTRACT",
      `${ticket.ticket} artifact path escapes its ${repositoryOutput ? "repository" : "control-plane"} root: ${artifactName}`,
      "declare an artifact path inside its registered root",
    );
  }
  let artifactStats;
  try {
    artifactStats = lstatSync(file);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    artifactStats = null;
  }
  if (artifactStats !== null) {
    if (artifactStats.isSymbolicLink()) {
      fail(
        "GATE",
        `${ticket.ticket} artifact path contains a symlink: ${file}`,
        "replace the artifact path with a regular file inside its registered root",
      );
    }
    const actualRoot = realpathSync(root);
    const actualFile = realpathSync(file);
    if (repositoryOutput) {
      const actualRepository = realpathSync(context.repoRoot);
      const actualRootRelative = relative(actualRepository, actualRoot);
      if (
        actualRootRelative === ".." ||
        actualRootRelative.startsWith(`..${process.platform === "win32" ? "\\\\" : "/"}`) ||
        isAbsolute(actualRootRelative)
      ) {
        fail(
          "GATE",
          `${ticket.ticket} repository artifact root resolves outside the repository: ${actualRoot}`,
          "replace the artifact root with a directory inside the registered repository",
        );
      }
    }
    const actualRelative = relative(actualRoot, actualFile);
    if (
      actualRelative === "" ||
      actualRelative === ".." ||
      actualRelative.startsWith(`..${process.platform === "win32" ? "\\\\" : "/"}`) ||
      isAbsolute(actualRelative)
    ) {
      fail(
        "GATE",
        `${ticket.ticket} artifact path resolves outside its ${repositoryOutput ? "repository" : "control-plane"} root: ${artifactName}`,
        "replace the path or symlink with an artifact inside the registered root",
      );
    }
  }
  return file;
}

function writeBootstrapArtifact(ticket, packet, context, receipt) {
  if (!packet.artifacts.includes("bootstrap.json")) {
    fail(
      "CONTRACT",
      "P0-00 packet does not declare bootstrap.json",
      "declare bootstrap.json as the P0-00 packet artifact before running the bootstrap proof",
    );
  }
  const file = artifactPath(ticket, packet, "bootstrap.json", context);
  const output = canonicalBootstrapReceipt(receipt);
  writeArtifact(
    context.controlRoot,
    file,
    output,
    "P0-00 bootstrap receipt",
    context.pathProbe,
    context.readMemo,
  );
  return file;
}

function validateBootstrapArtifact(ticket, packet, result, context) {
  if (ticket.ticket !== "P0-00") return;
  if (!isRecord(result.focused) || typeof result.focused.output !== "string") {
    fail(
      "GATE",
      "P0-00 result.json has no focused proof output",
      "record the canonical focused bootstrap output before accepting P0-00",
    );
  }
  const file = artifactPath(ticket, packet, "bootstrap.json", context);
  const output = readText(
    file,
    "P0-00 bootstrap receipt",
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  let receipt;
  try {
    receipt = JSON.parse(output);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    fail(
      "GATE",
      `P0-00 bootstrap receipt is malformed: ${detail}`,
      "regenerate the canonical bootstrap receipt before accepting P0-00",
    );
  }
  validateBootstrapReceipt(receipt, { context });
  const canonical = canonicalBootstrapReceipt(receipt);
  if (output !== canonical || result.focused.output !== canonical) {
    fail(
      "GATE",
      "P0-00 bootstrap receipt does not equal its canonical focused output",
      "regenerate bootstrap.json and result.json from the same focused proof",
    );
  }
}

function validateArtifactEntry(ticket, packet, entry, context) {
  if (!isRecord(entry) || entry.ticket !== ticket.ticket) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json is not bound to its ticket`,
      "regenerate the artifact entry from the current ticket reservation",
    );
  }
  const schemaVersion = receiptSchemaVersion(entry, ticket.ticket);
  if (
    schemaVersion === LEGACY_RECEIPT_SCHEMA_VERSION &&
    !Object.hasOwn(entry, "implementationCommit")
  ) {
    fail(
      "GATE",
      `${ticket.ticket} legacy entry.json has no implementation commit binding`,
      "migrate the receipt to schema version 2 with the full accepted implementation commit",
    );
  }
  if (!isRecord(entry.authority)) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json has no authority binding`,
      "regenerate the artifact entry with the current authority hashes",
    );
  }
  for (const [name, document] of Object.entries(context.authority.documents)) {
    if (!isRecord(document)) {
      fail("AUTH", `authority document ${name} must be an object`, "repair authority.json");
    }
    if (!Object.hasOwn(document, "sha256")) continue;
    const authorityHash = requireSha256(document.sha256, `authority document ${name} sha256`);
    const entryHash = entryAuthorityHash(entry.authority, name, ticket.ticket);
    if (entryHash !== authorityHash) {
      fail(
        "GATE",
        `${ticket.ticket} entry.json has a stale ${name} authority hash`,
        "regenerate the artifact entry from the current authority documents",
      );
    }
  }

  const baseCommit = requireString(ticket.baseCommit, `ticket ${ticket.ticket} baseCommit`, "GATE");
  if (!COMMIT_PATTERN.test(baseCommit) || entry.baseCommit !== baseCommit) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json is bound to a stale base commit`,
      "regenerate the artifact entry from the current ticket base commit",
    );
  }
  const branch = requireString(
    ticket.authority?.branch,
    `ticket ${ticket.ticket} authority branch`,
    "GATE",
  );
  if (entry.branch !== branch) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json is bound to branch ${String(entry.branch)}, not ${branch}`,
      "regenerate the artifact entry on the registered branch",
    );
  }
  const worktree = requireString(ticket.worktree, `ticket ${ticket.ticket} worktree`, "GATE");
  const canonicalWorktree = canonicalExistingDirectory(
    worktree,
    `ticket ${ticket.ticket} worktree`,
    "GATE",
  );
  const entryWorktree = requireString(entry.worktree, `${ticket.ticket} entry worktree`, "GATE");
  if (
    canonicalExistingDirectory(entryWorktree, `${ticket.ticket} entry worktree`, "GATE") !==
    canonicalWorktree
  ) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json is bound to worktree ${entryWorktree}, not ${worktree}`,
      "regenerate the artifact entry in the registered worktree or its canonical alias",
    );
  }
  if (ticket.state === "accepted" && !Object.hasOwn(ticket, "implementationCommit")) {
    fail(
      "GATE",
      `${ticket.ticket} accepted ticket has no implementation commit`,
      "record the full accepted implementation commit before consuming its artifacts",
    );
  }
  if (Object.hasOwn(ticket, "implementationCommit")) {
    const implementationCommit = requireString(
      ticket.implementationCommit,
      `ticket ${ticket.ticket} implementationCommit`,
      "GATE",
    );
    if (!COMMIT_PATTERN.test(implementationCommit)) {
      fail(
        "GATE",
        `${ticket.ticket} ticket has an invalid implementation commit`,
        "record a full accepted implementation commit before consuming its artifacts",
      );
    }
    if (entry.implementationCommit !== implementationCommit) {
      fail(
        "GATE",
        `${ticket.ticket} entry.json is bound to a stale implementation commit`,
        "regenerate the artifact entry from the accepted implementation commit",
      );
    }
  } else if (entry.implementationCommit !== null && entry.implementationCommit !== undefined) {
    if (
      typeof entry.implementationCommit !== "string" ||
      !COMMIT_PATTERN.test(entry.implementationCommit)
    ) {
      fail(
        "GATE",
        `${ticket.ticket} entry.json has an invalid implementation commit`,
        "record a full implementation commit in the artifact entry",
      );
    }
  }
  if (!Array.isArray(entry.packetArtifacts)) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json has no packet artifact binding`,
      "regenerate the artifact entry from the current PLAN packet",
    );
  }
  const expectedArtifacts = packet.artifacts.toSorted();
  const actualArtifacts = entry.packetArtifacts
    .filter((name) => typeof name === "string")
    .toSorted();
  if (
    actualArtifacts.length !== entry.packetArtifacts.length ||
    JSON.stringify(actualArtifacts) !== JSON.stringify(expectedArtifacts)
  ) {
    fail(
      "GATE",
      `${ticket.ticket} entry.json has a stale packet artifact list`,
      "regenerate the artifact entry from the current PLAN packet",
    );
  }
}

function validateP402AcceptanceEvidence(ticket, packet, context) {
  if (ticket.ticket !== "P4-02") return;
  const reportName = "tier-bcd-report.json";
  const scheduleName = "scheduled-failure-log.json";
  if (!packet.artifacts.includes(reportName) || !packet.artifacts.includes(scheduleName)) return;
  const report = readJson(
    artifactPath(ticket, packet, reportName, context),
    `${ticket.ticket} ${reportName}`,
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  const schedule = readJson(
    artifactPath(ticket, packet, scheduleName, context),
    `${ticket.ticket} ${scheduleName}`,
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  const reportStatus = isRecord(report) && typeof report.status === "string" ? report.status : null;
  const scheduleStatus =
    isRecord(schedule) && typeof schedule.status === "string" ? schedule.status : null;
  const release = isRecord(report) && isRecord(report.release) ? report.release : null;
  const targets = release?.targets;
  const claims = isRecord(report) && isRecord(report.claims) ? report.claims : null;
  const targetIds =
    Array.isArray(targets) &&
    targets.every((target) => isRecord(target) && typeof target.id === "string")
      ? targets.map((target) => target.id)
      : [];
  const exactTargetIds =
    targetIds.length === P402_RELEASE_TARGET_IDS.length &&
    new Set(targetIds).size === targetIds.length &&
    P402_RELEASE_TARGET_IDS.every((targetId) => targetIds.includes(targetId));
  const availableTargetCount =
    Array.isArray(targets) &&
    targets.every(
      (target) =>
        isRecord(target) &&
        target.status === "available" &&
        target.routeEvidence === "available" &&
        target.parser === "available" &&
        target.attestationStatus === "verified",
    )
      ? targets.length
      : -1;
  const reportAvailable =
    reportStatus === "available" &&
    release !== null &&
    Array.isArray(targets) &&
    targets.length === P402_RELEASE_TARGET_IDS.length &&
    exactTargetIds &&
    release.totalTargets === targets.length &&
    release.availableTargets === targets.length &&
    release.conditionalTargets === 0 &&
    availableTargetCount === targets.length &&
    claims !== null &&
    claims.physicalRouteClaims === targets.length &&
    claims.supportedCells === targets.length &&
    claims.conditionalJobs === 0;
  const runs = isRecord(schedule) && Array.isArray(schedule.runs) ? schedule.runs : [];
  const scheduleIds = runs.map((run) => (isRecord(run) ? run.id : null));
  const exactScheduleIds =
    scheduleIds.length === P402_SCHEDULE_IDS.length &&
    scheduleIds.every((id) => typeof id === "string") &&
    new Set(scheduleIds).size === scheduleIds.length &&
    P402_SCHEDULE_IDS.every((scheduleId) => scheduleIds.includes(scheduleId));
  const schedulesPassed =
    exactScheduleIds &&
    runs.every(
      (run) =>
        isRecord(run) &&
        run.status === "passed" &&
        Array.isArray(run.failures) &&
        run.failures.length === 0 &&
        Array.isArray(run.blockers) &&
        run.blockers.length === 0 &&
        Array.isArray(run.capabilityDisables) &&
        run.capabilityDisables.length === 0 &&
        run.nextCommand === "none",
    );
  if (
    !reportAvailable ||
    scheduleStatus !== "passed" ||
    !isRecord(schedule) ||
    schedule.failClosed !== true ||
    !schedulesPassed
  ) {
    fail(
      "GATE",
      `${ticket.ticket} evidence is ${reportStatus ?? "invalid"}/${scheduleStatus ?? "invalid"} or lacks exact available target coverage, not accepted evidence`,
      "rerun the focused P4-02 lab with an externally provisioned scheduler and route evidence",
    );
  }
}

function validateArtifactDirectory(ticketId, context, requiredDigestNames) {
  const ticket = getTicket(context.control, ticketId);
  const packet = loadPacket(context.authority.documents.plan.path, ticketId, context.readMemo);
  const directory = artifactDirectory(ticketId, context);
  const entryPath = join(directory, "entry.json");
  const entry = readJson(
    entryPath,
    `${ticketId} entry`,
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  validateArtifactEntry(ticket, packet, entry, context);
  const resultPath = join(directory, "result.json");
  const result = readJson(
    resultPath,
    `${ticketId} result`,
    context.controlRoot,
    "GATE",
    context.readMemo,
  );
  if (
    !isRecord(result) ||
    result.ticket !== ticketId ||
    result.status !== "passed" ||
    !isRecord(result.artifactDigests)
  ) {
    fail(
      "GATE",
      `${ticketId} result.json is incomplete or not passed`,
      "run the focused ticket test and record its artifact digests",
    );
  }
  validateBootstrapArtifact(ticket, packet, result, context);
  const required = [...COMMON_ARTIFACTS, ...packet.artifacts];
  const patchPath = join(directory, "diff.patch");
  const diffPath =
    controlPathExists(context.controlRoot, patchPath, `${ticketId} diff.patch`, "GATE") !== null
      ? patchPath
      : join(directory, "diff.txt");
  secureControlPath(context.controlRoot, diffPath, `${ticketId} diff`, "GATE");
  required.push(basename(diffPath));
  const digestNames = required.filter((name) => name !== RECEIPT_ARTIFACT);
  const digests = {};
  const mustMatch = requiredDigestNames ?? digestNames;
  const immutableSources = immutableArtifactSources(ticketId, directory, result, context, ticket);
  for (const name of digestNames) {
    const source =
      immutableSources === undefined
        ? null
        : immutableArtifactSource(immutableSources, name, ticket, ticketId, context);
    const file =
      COMMON_ARTIFACTS.includes(name) || name === basename(diffPath)
        ? join(directory, name)
        : artifactPath(ticket, packet, name, context);
    const digest =
      source === null
        ? artifactDigest(
            file,
            COMMON_ARTIFACTS.includes(name) || name === basename(diffPath)
              ? context.controlRoot
              : undefined,
            context.readMemo,
          )
        : sha256ImmutableArtifact(source.commit, source.path, context);
    digests[name] = digest;
    const expected = result.artifactDigests[name];
    if (mustMatch.includes(name) && expected !== digest) {
      fail(
        "GATE",
        `${ticketId} artifact digest is stale for ${name}`,
        "regenerate result.json after writing the artifact",
      );
    }
  }
  validateP402AcceptanceEvidence(ticket, packet, context);
  if (ticket.state === "planned") {
    fail(
      "GATE",
      `${ticketId} is planned and has no runnable acceptance state`,
      "reserve the ticket before running its artifact gate",
    );
  }
  return { digests, packet, result, ticket };
}

function recordArtifactDigests(ticketId, context) {
  const commonDigestNames = [
    ...COMMON_ARTIFACTS.filter((name) => name !== RECEIPT_ARTIFACT),
    "diff.patch",
    "diff.txt",
  ];
  const { digests, result } = validateArtifactDirectory(ticketId, context, commonDigestNames);
  writeArtifact(
    context.controlRoot,
    join(artifactDirectory(ticketId, context), "result.json"),
    `${JSON.stringify({ ...result, artifactDigests: { ...result.artifactDigests, ...digests } }, null, 2)}\n`,
    `${ticketId} result`,
    context.pathProbe,
    context.readMemo,
  );
}

function runFocusedTest(ticket, context) {
  if (ticket.ticket === "P0-00") {
    const receipt = createBootstrapReceipt({ context });
    validateBootstrapReceipt(receipt, { context });
    return {
      command: focusedCommand(ticket.ticket),
      output: canonicalBootstrapReceipt(receipt),
    };
  }
  const command = focusedCommand(ticket.ticket);
  if (command === null) {
    fail(
      "GATE",
      `ticket ${ticket.ticket} has no registered focused test command`,
      "add a focused deterministic test command to the P0-01 runner before dispatch",
    );
  }
  const [executable, ...arguments_] = command;
  const result = context.spawn(executable, arguments_, { cwd: context.repoRoot, encoding: "utf8" });
  if (result.error !== undefined || result.status !== 0) {
    const detail = result.error?.message ?? result.stderr.trim() ?? "unknown test failure";
    fail(
      "GATE",
      `focused test for ${ticket.ticket} failed: ${detail}`,
      "repair the focused test failure before handoff",
    );
  }
  return { command: [executable, ...arguments_], output: result.stdout.trim() };
}

function actionEntry(args, context) {
  const ticketId = parseTicketArguments(args);
  const { packet, ticket } = validateTicketForEntry(ticketId, context);
  writeCommonArtifacts(ticket, packet, context, "entry", {
    artifactDigests: {},
    status: "not-run",
    ticket: ticketId,
  });
  return `sytui-entry: ${ticketId} accepted for focused work`;
}

function actionTest(args, context) {
  const ticketId = parseTicketArguments(args);
  const { packet, ticket } = validateTicketForEntry(ticketId, context);
  const focused = runFocusedTest(ticket, context);
  writeCommonArtifacts(ticket, packet, context, "test", {
    artifactDigests: {},
    focused,
    status: "passed",
    ticket: ticketId,
  });
  return `sytui-test: ${ticketId} focused checks passed`;
}

function parseBootstrapArguments(args) {
  if (args.length === 0) return;
  if (args.length !== 2 || args[0] !== "--ticket" || args[1] !== "P0-00") {
    fail(
      "AUTH",
      "bootstrap command requires no arguments or exactly --ticket P0-00",
      "run the P0-00 bootstrap proof without arguments or with --ticket P0-00",
    );
  }
}

function actionBootstrap(args, options) {
  parseBootstrapArguments(args);
  const context = loadContext(options);
  const { packet, ticket } = validateTicketForEntry("P0-00", context);
  const receipt = createBootstrapReceipt({ context });
  validateBootstrapReceipt(receipt, { context });
  writeBootstrapArtifact(ticket, packet, context, receipt);
  return canonicalBootstrapReceipt(receipt);
}

function actionArtifacts(args, context) {
  const ticketId = parseTicketArguments(args);
  validateTicketForEntry(ticketId, context);
  recordArtifactDigests(ticketId, context);
  validateArtifactDirectory(ticketId, context);
  return `sytui-artifacts: ${ticketId} artifacts and digests verified`;
}

function actionPhase(args, context) {
  const phase = parsePhaseArguments(args);
  validateCurrentAuthority(context);
  const tickets = context.control.tickets.filter(
    (ticket) => isRecord(ticket) && ticket.phase === phase,
  );
  if (tickets.length === 0) {
    fail(
      "AUTH",
      `no tickets are registered for ${phase}`,
      "repair the ticket register before running the phase gate",
    );
  }
  for (const ticket of tickets) {
    if (ticket.state !== "accepted") {
      fail(
        "GATE",
        `${ticket.ticket} is ${ticket.state}, so ${phase} cannot pass`,
        "accept or block every phase ticket before the phase gate",
      );
    }
    validateArtifactDirectory(ticket.ticket, context);
  }
  return `sytui-phase: ${phase} accepted`;
}

export function runAction(action, args, options = {}) {
  if (action === "bootstrap") return actionBootstrap(args, options);
  const context = loadContext(options);
  if (action === "entry") return actionEntry(args, context);
  if (action === "test") return actionTest(args, context);
  if (action === "artifacts") return actionArtifacts(args, context);
  if (action === "phase") return actionPhase(args, context);
  fail("AUTH", `unknown SyTUI runner action ${action}`, "use entry, test, artifacts, or phase");
}

function main() {
  const [action, ...args] = process.argv.slice(2);
  try {
    process.stdout.write(`${runAction(action, args)}\n`);
  } catch (error) {
    if (error instanceof TicketRunnerError) {
      process.stderr.write(`sytui-runner ${error.code}: ${error.message}; ${error.remedy}\n`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

if (
  process.argv[1] !== undefined &&
  realpathSync(process.argv[1]) === realpathSync(import.meta.filename)
)
  main();
