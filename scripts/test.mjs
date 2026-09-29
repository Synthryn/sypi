#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = realpathSync(join(SCRIPT_DIR, ".."));
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const TEST_CONFIG = join(SCRIPT_DIR, "test.config.mjs");
const HELPER = fileURLToPath(import.meta.url);
const MAX_DEADLINE_MS = 120_000;
const DIAGNOSTIC_LIMIT = 16 * 1024;
const MAX_REPORT_BYTES = 4 * 1024 * 1024;

function fail(message) {
  throw new Error(`selected-test: ${message}`);
}

function parseArgs(args) {
  const files = [];
  let caseName;
  let deadlineMs = MAX_DEADLINE_MS;
  for (let i = 0; i < args.length; i++) {
    const option = args[i];
    if (option === "--files") {
      const file = args[++i];
      if (!file || file.startsWith("--")) fail("--files requires a literal test file");
      files.push(file);
    } else if (option === "--case") {
      if (caseName !== undefined) fail("--case may be supplied only once");
      caseName = args[++i];
      if (!caseName?.trim()) fail("--case must be a non-empty full test name");
    } else if (option === "--deadline-ms") {
      const raw = args[++i];
      if (!/^[1-9]\d*$/u.test(raw ?? "")) fail("--deadline-ms must be a positive integer");
      deadlineMs = Number(raw);
      if (!Number.isSafeInteger(deadlineMs) || deadlineMs < 1000 || deadlineMs > MAX_DEADLINE_MS) {
        fail(`--deadline-ms must be between 1000 and ${MAX_DEADLINE_MS}`);
      }
    } else {
      fail(`unsupported option ${option}`);
    }
  }
  if (files.length === 0) fail("at least one --files selection is required");
  return { files, caseName, deadlineMs };
}

function isWithin(root, path) {
  const pathFromRoot = relative(root, path);
  return pathFromRoot === "" || (!pathFromRoot.startsWith(`..${sep}`) && pathFromRoot !== "..");
}

function configFor(pathFromRoot) {
  if (pathFromRoot.startsWith("test/") || pathFromRoot.startsWith("tooling/")) {
    return { id: "root", root: ROOT, config: join(ROOT, "vitest.config.ts"), runner: VITEST };
  }
  if (pathFromRoot.startsWith("packages/extensions/")) {
    return {
      id: "extensions",
      root: ROOT,
      config: join(ROOT, "vitest.optional-packages.config.ts"),
      runner: VITEST,
    };
  }
  if (
    pathFromRoot.startsWith("packages/tui/test/") &&
    !pathFromRoot.startsWith("packages/tui/test/vitest/")
  ) {
    fail(`Node built-in test file needs its named direct runner: ${pathFromRoot}`);
  }
  const packageMatch = /^packages\/(ai|agent|coding-agent|tui)\//u.exec(pathFromRoot);
  if (packageMatch) {
    const packageRoot = join(ROOT, "packages", packageMatch[1]);
    const localRunner = join(packageRoot, "node_modules", "vitest", "vitest.mjs");
    return {
      id: packageMatch[1],
      root: packageRoot,
      config: join(packageRoot, "vitest.config.ts"),
      runner: existsSync(localRunner) ? localRunner : VITEST,
    };
  }
  const sqlitePath = "packages/storage/sqlite-node/";
  if (pathFromRoot.startsWith(sqlitePath)) {
    const packageRoot = join(ROOT, "packages/storage/sqlite-node");
    return {
      id: "storage-sqlite-node",
      root: packageRoot,
      config: join(ROOT, "vitest.base.ts"),
      runner: VITEST,
    };
  }
  fail(`test root is not approved: ${pathFromRoot}`);
}

function resolveSelection(files) {
  const selected = [];
  const lanes = new Map();
  for (const input of files) {
    const path = resolve(ROOT, input);
    if (!isWithin(ROOT, path)) fail(`path is outside the repository: ${input}`);
    if (!existsSync(path)) {
      if (/[*?{}]/u.test(input)) fail(`glob selectors are not allowed: ${input}`);
      fail(`selected file does not exist: ${input}`);
    }
    if (!statSync(path).isFile()) fail(`directories and non-files are not allowed: ${input}`);
    const realPath = realpathSync(path);
    if (!isWithin(ROOT, realPath)) fail(`selected file resolves outside the repository: ${input}`);
    const pathFromRoot = relative(ROOT, realPath).split(sep).join("/");
    if (!pathFromRoot.endsWith(".test.ts")) {
      fail(`only Vitest .test.ts files are supported: ${pathFromRoot}`);
    }
    if (/(?:^|\/)(?:fixtures?|node_modules|\.worktrees)(?:\/|$)/u.test(pathFromRoot)) {
      fail(`fixtures and dependency/worktree copies are not selectable: ${pathFromRoot}`);
    }
    if (pathFromRoot.startsWith("packages/coding-agent/test/artifact/")) {
      fail("packed-artifact suites require coordinator preparation and are not worker selections");
    }
    const lane = configFor(pathFromRoot);
    if (!existsSync(lane.config)) fail(`configured runner is unavailable: ${lane.config}`);
    if (!existsSync(lane.runner)) fail(`pinned Vitest runner is unavailable: ${lane.runner}`);
    if (lanes.size > 0 && !lanes.has(lane.id))
      fail("one invocation cannot mix runner configurations");
    lanes.set(lane.id, lane);
    if (selected.some((entry) => entry.path === realPath))
      fail(`duplicate file selection: ${pathFromRoot}`);
    selected.push({ path: realPath, pathFromRoot, lane });
  }
  return { selected, lane: lanes.values().next().value };
}

function hash(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function fingerprints(selected, lane) {
  const paths = new Set([
    ...selected.map((entry) => entry.path),
    lane.config,
    join(dirname(lane.runner), "package.json"),
    HELPER,
    join(ROOT, "package.json"),
    join(ROOT, "package-lock.json"),
    join(ROOT, "vitest.base.ts"),
    TEST_CONFIG,
  ]);
  return new Map([...paths].filter(existsSync).map((path) => [path, hash(path)]));
}

function compareFingerprints(before) {
  const changed = [];
  for (const [path, digest] of before) {
    if (!existsSync(path) || hash(path) !== digest) changed.push(relative(ROOT, path));
  }
  return changed;
}

function appendTail(current, chunk) {
  const next = Buffer.concat([current, chunk]);
  return next.length > DIAGNOSTIC_LIMIT ? next.subarray(next.length - DIAGNOSTIC_LIMIT) : next;
}

function groupExists(pid) {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    throw error;
  }
}

function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

async function waitForGroupExit(pid, milliseconds) {
  const stopAt = Date.now() + milliseconds;
  while (Date.now() < stopAt) {
    if (!groupExists(pid)) return true;
    await delay(50);
  }
  return !groupExists(pid);
}

async function stopProcessTree(child, graceMs) {
  if (!child.pid) return { verified: true, method: "not-started" };
  if (process.platform === "win32") {
    // ponytail: without Windows Job Objects, terminate the visible process tree and report cleanup unverified.
    const killer = spawn("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const timeoutController = new AbortController();
    const killerExit = await Promise.race([
      new Promise((resolveExit) => {
        killer.once("error", () => resolveExit(null));
        killer.once("close", (code) => resolveExit(code));
      }),
      delay(graceMs, undefined, { signal: timeoutController.signal })
        .then(() => {
          killer.kill();
          return null;
        })
        .catch(() => null),
    ]);
    timeoutController.abort();
    return { verified: false, method: "taskkill /T", taskkillExit: killerExit };
  }

  signalGroup(child.pid, "SIGTERM");
  if (await waitForGroupExit(child.pid, Math.min(300, graceMs))) {
    return { verified: true, method: "process-group SIGTERM" };
  }
  signalGroup(child.pid, "SIGKILL");
  return {
    verified: await waitForGroupExit(child.pid, Math.max(0, graceMs - 300)),
    method: "process-group SIGKILL",
  };
}

async function runChild(command, args, { cwd, env, deadlineAt }) {
  const child = spawn(command, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let stdout = Buffer.alloc(0);
  let stderr = Buffer.alloc(0);
  let directExit;
  let spawnError;
  child.stdout?.on("data", (chunk) => {
    stdout = appendTail(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendTail(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  child.once("exit", (code, signal) => {
    directExit = { code, signal };
  });
  const closed = new Promise((resolveClose) => {
    child.once("close", (code, signal) => resolveClose({ code, signal }));
  });

  const reserve = Math.min(5000, Math.max(500, Math.floor((deadlineAt - Date.now()) / 10)));
  const runUntil = deadlineAt - reserve;
  const timeoutController = new AbortController();
  let resolveSignal;
  const signalReceived = new Promise((resolveSignalReceived) => {
    resolveSignal = resolveSignalReceived;
  });
  const onSignal = (signal) => resolveSignal(signal);
  const onSigint = () => onSignal("SIGINT");
  const onSigterm = () => onSignal("SIGTERM");
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  let completed;
  try {
    completed = await Promise.race([
      closed.then((result) => ({ kind: "closed", result })),
      signalReceived.then((signal) => ({ kind: "signal", signal })),
      delay(Math.max(1, runUntil - Date.now()), undefined, { signal: timeoutController.signal })
        .then(() => ({ kind: "timeout" }))
        .catch(() => ({ kind: "cancelled" })),
    ]);
  } finally {
    timeoutController.abort();
    process.removeListener("SIGINT", onSigint);
    process.removeListener("SIGTERM", onSigterm);
  }
  let timedOut = completed.kind === "timeout";
  const interrupted = completed.kind === "signal";
  let closeResult = completed.kind === "closed" ? completed.result : undefined;
  let cleanup;
  let unexpectedDescendants = false;
  if (timedOut || interrupted) {
    const remaining = deadlineAt - Date.now() - 250;
    cleanup = await stopProcessTree(
      child,
      interrupted ? Math.max(0, Math.min(2000, remaining)) : Math.max(0, remaining),
    );
    const closeController = new AbortController();
    closeResult = await Promise.race([
      closed,
      delay(Math.max(0, deadlineAt - Date.now() - 100), undefined, {
        signal: closeController.signal,
      })
        .then(() => undefined)
        .catch(() => undefined),
    ]);
    closeController.abort();
  } else if (child.pid && process.platform !== "win32" && groupExists(child.pid)) {
    unexpectedDescendants = true;
    cleanup = await stopProcessTree(child, Math.max(0, deadlineAt - Date.now() - 250));
  } else {
    cleanup = {
      verified: process.platform !== "win32",
      method: process.platform === "win32" ? "unverified on Windows" : "empty process group",
    };
  }
  return {
    code: closeResult?.code ?? (timedOut ? null : 1),
    signal: closeResult?.signal ?? directExit?.signal,
    directExit,
    stdioClosed: closeResult !== undefined,
    spawnError,
    timedOut,
    interrupted,
    interruptSignal: completed.kind === "signal" ? completed.signal : undefined,
    unexpectedDescendants,
    cleanup,
    stdout: stdout.toString("utf8"),
    stderr: stderr.toString("utf8"),
  };
}

function normalizeReportPath(path, root) {
  const resolved = isAbsolute(path) ? resolve(path) : resolve(root, path);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function summarizeReport(report, selected, caseName, lane) {
  if (!report || !Array.isArray(report.testResults))
    fail("runner did not produce a complete JSON report");
  const expected = selected.map((entry) => entry.path).toSorted();
  const actual = report.testResults
    .map((result) => normalizeReportPath(result.name, lane.root))
    .toSorted();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(
      `executed files differ from selection (expected ${expected.join(", ")}; got ${actual.join(", ") || "none"})`,
    );
  }
  const cases = report.testResults.flatMap((result) => result.assertionResults ?? []);
  if (cases.length === 0) fail("selected file executed zero cases");
  if (caseName !== undefined) {
    const matches = cases.filter((testCase) => testCase.fullName === caseName);
    if (matches.length === 0) fail(`case did not match exactly: ${caseName}`);
    if (matches.length !== 1) fail(`case name is ambiguous: ${caseName}`);
    if (matches[0].status !== "passed")
      fail(`required case did not pass: ${caseName} (${matches[0].status})`);
    const unexpectedlyRun = cases.filter(
      (testCase) =>
        testCase.fullName !== caseName && ["passed", "failed"].includes(testCase.status),
    );
    if (unexpectedlyRun.length > 0)
      fail("case filter executed tests outside the literal selection");
  } else {
    const incomplete = cases.filter((testCase) => testCase.status !== "passed");
    if (incomplete.length > 0) {
      fail(
        `selected file contains failed, skipped, or todo cases: ${incomplete.map((item) => `${item.fullName} (${item.status})`).join(", ")}`,
      );
    }
  }
  if (
    report.success !== true ||
    report.numFailedTests > 0 ||
    (caseName === undefined && (report.numPendingTests > 0 || report.numTodoTests > 0))
  ) {
    fail("runner report contains failures, pending tests, or todos");
  }
  return cases;
}

async function main() {
  const started = Date.now();
  const { files, caseName, deadlineMs } = parseArgs(process.argv.slice(2));
  const { selected, lane } = resolveSelection(files);
  const before = fingerprints(selected, lane);
  const tempDir = mkdtempSync(join(tmpdir(), "sypi-selected-test-"));
  const reportFile = join(tempDir, "vitest.json");
  const selectedFiles = selected.map((entry) =>
    relative(lane.root, entry.path).split(sep).join("/"),
  );
  const sourceDigest = createHash("sha256")
    .update(
      [...before]
        .map(([path, digest]) => `${relative(ROOT, path)}:${digest}`)
        .toSorted()
        .join("\n"),
    )
    .digest("hex");
  const nodeVersion = process.version;
  const vitestPackage = JSON.parse(
    readFileSync(join(dirname(lane.runner), "package.json"), "utf8"),
  );
  const deadlineAt = started + deadlineMs;

  console.log(
    `selected-test: repo=${ROOT} config=${relative(ROOT, lane.config)} runner=Vitest@${vitestPackage.version} node=${nodeVersion} native=${process.platform}/${process.arch};modules=${process.versions.modules};napi=${process.versions.napi};v8=${process.versions.v8}`,
  );
  console.log(
    `selected-test: files=${selected.map((entry) => entry.pathFromRoot).join(", ")} case=${caseName ?? "all required cases"} workers=1 deadline=${deadlineMs}ms input=${sourceDigest}`,
  );

  try {
    if (Date.now() >= deadlineAt) fail("deadline elapsed before runner setup completed");
    const child = await runChild(
      process.execPath,
      [
        lane.runner,
        "run",
        "--config",
        TEST_CONFIG,
        "--root",
        lane.root,
        "--no-file-parallelism",
        "--maxWorkers=1",
        ...selectedFiles,
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          SYPI_SELECTED_CONFIG: lane.config,
          SYPI_SELECTED_ROOT: lane.root,
          SYPI_SELECTED_FILES: JSON.stringify(selectedFiles),
          SYPI_SELECTED_CASE: caseName ?? "",
          SYPI_SELECTED_REPORT: reportFile,
          SYPI_SELECTED_TEMP: tempDir,
          SYPI_CODING_AGENT_DIR: join(tempDir, "agent"),
          SYPI_OFFLINE: "1",
          SYPI_CREDENTIAL_STORE: "file",
        },
        deadlineAt,
      },
    );
    if (child.timedOut)
      fail(
        `timed out after ${deadlineMs}ms; direct-exit=${child.directExit ? "yes" : "no"}; stdio=${child.stdioClosed ? "closed" : "open"}; report=${existsSync(reportFile) ? "present" : "missing"}; cleanup=${child.cleanup.method}/${child.cleanup.verified ? "verified" : "incomplete"}`,
      );
    if (child.interrupted)
      fail(
        `interrupted by ${child.interruptSignal}; cleanup=${child.cleanup.method}/${child.cleanup.verified ? "verified" : "incomplete"}`,
      );
    if (child.unexpectedDescendants)
      fail(
        `runner exited with owned descendants; cleanup=${child.cleanup.method}/${child.cleanup.verified ? "verified" : "incomplete"}`,
      );
    if (child.spawnError) fail(`runner spawn failed: ${child.spawnError.message}`);
    if (!child.stdioClosed) fail("runner stdout/stderr did not close before the deadline");
    if (!child.cleanup.verified)
      fail(`owned process cleanup is unverified: ${child.cleanup.method}`);
    if (!existsSync(reportFile)) {
      if (child.stderr) process.stderr.write(child.stderr);
      fail("runner exited without its required report");
    }
    if (statSync(reportFile).size > MAX_REPORT_BYTES)
      fail(`runner report exceeded ${MAX_REPORT_BYTES} bytes`);
    const report = JSON.parse(readFileSync(reportFile, "utf8"));
    const cases = report.testResults?.flatMap((result) => result.assertionResults ?? []) ?? [];
    const actualFiles = report.testResults?.map((result) => result.name) ?? [];
    const reportedCases = cases.map((item) => ({
      name: item.fullName,
      status: item.status,
      ...(item.status === "failed" && item.failureMessages?.length > 0
        ? { failure: item.failureMessages.join("\n").slice(0, 4096) }
        : {}),
    }));
    console.log(
      `selected-test: report files=${JSON.stringify(actualFiles)} cases=${JSON.stringify(reportedCases)} success=${report.success === true}`,
    );
    let validationError;
    try {
      summarizeReport(report, selected, caseName, lane);
    } catch (error) {
      validationError = error;
    }
    const changed = compareFingerprints(before);
    if (changed.length > 0)
      fail(`validated inputs changed during execution: ${changed.join(", ")}`);
    if (validationError) throw validationError;
    if (child.code !== 0) {
      const diagnostic = child.stderr || child.stdout;
      if (diagnostic) process.stderr.write(diagnostic);
      fail(`runner exited ${child.code ?? child.signal ?? "without a status"}`);
    }
    console.log(
      `selected-test: passed files=${selected.map((entry) => entry.pathFromRoot).join(", ")} cases=${cases.filter((item) => caseName === undefined || item.fullName === caseName).length} cleanup=${child.cleanup.method}/verified elapsed=${Date.now() - started}ms input=${sourceDigest}`,
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
    if (Date.now() > deadlineAt) fail(`report or teardown exceeded ${deadlineMs}ms deadline`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
