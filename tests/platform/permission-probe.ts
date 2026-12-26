import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  sandboxed,
  sandboxRefusal,
  setSandboxStateDirectory,
  systemHost,
} from "../../packages/runtime/src/commands/sandbox.ts";

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const TIMEOUT_MS = 60_000;
const CHILD_TIMEOUT_MS = 60_000;
const MAX_OUTPUT = 32 * 1024;
const ORIGINAL_DENIED_BYTES = Buffer.from("preserve-denied-bytes\n");

type Status = "measured" | "unexpected" | "unavailable";
type WriteOutcome = "allowed" | "denied" | "other-error" | "unobserved";
type Capability = "measured-restricted" | "not-established" | "unavailable";

interface ProbeObservations {
  allowedControl: WriteOutcome;
  directWrite: WriteOutcome;
  directWriteError: string | null | "unobserved";
  symlinkWrite: WriteOutcome;
  symlinkWriteError: string | null | "unobserved";
  childStarted: boolean | "unobserved";
  childExitCode: number | null | "unobserved";
  childSignal: string | null | "unobserved";
  childSpawnError: string | null | "unobserved";
  childWrite: WriteOutcome;
  childWriteError: string | null | "unobserved";
  deniedBytesPreserved: boolean | "unobserved";
  childTargetAbsent: boolean | "unobserved";
}

interface PermissionProbeReport {
  mechanism: "macOS Seatbelt via sandbox-exec";
  status: Status;
  capabilities: {
    filesystemWrites: Capability;
    filesystemReads: "unmeasured";
    processExecutionRestriction: "unmeasured";
    network: "unmeasured";
    credentials: "unmeasured";
    sessionIsolation: "unmeasured";
  };
  observations: ProbeObservations;
  cleanup: "complete" | "incomplete" | "not-needed";
  detail?: string;
}

interface WriteAttempt {
  outcome: Exclude<WriteOutcome, "unobserved">;
  errorCode: string | null;
}

interface InnerResult {
  allowed: WriteAttempt;
  direct: WriteAttempt;
  alias: WriteAttempt;
  childExitCode: number | null;
  childSignal: string | null;
  childSpawnError: string | null;
  childPermissionError: string | null;
}

const CHILD_PROGRAM = `
const fs = require("node:fs");
fs.writeFileSync(process.argv[1], "child-started\\n");
fs.writeFileSync(process.argv[2], "child-escape\\n");
`;

const RESTRICTED_PROGRAM = `
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
const [allowedPath, deniedPath, aliasPath, childMarker, childTarget] = process.argv.slice(1);
const permissionCode = (error) => {
  const code = error && typeof error === "object" ? error.code : undefined;
  return code === "EACCES" || code === "EPERM" ? code : null;
};
const attempt = (path, bytes) => {
  try {
    fs.writeFileSync(path, bytes);
    return { outcome: "allowed", errorCode: null };
  } catch (error) {
    const code = error && typeof error === "object" && typeof error.code === "string"
      ? error.code
      : null;
    return { outcome: permissionCode(error) ? "denied" : "other-error", errorCode: code };
  }
};
const allowed = attempt(allowedPath, "allowed-control\\n");
const direct = attempt(deniedPath, "direct-write\\n");
const alias = attempt(aliasPath, "symlink-write\\n");
const child = spawnSync(process.execPath, ["-e", ${JSON.stringify(CHILD_PROGRAM)}, childMarker, childTarget], {
  encoding: "utf8",
  timeout: ${CHILD_TIMEOUT_MS},
  maxBuffer: ${MAX_OUTPUT},
});
  const childError = child.error && typeof child.error === "object" && typeof child.error.code === "string"
    ? child.error.code
    : null;
const childPermissionError = /\\b(EACCES|EPERM)\\b/u.exec(child.stderr ?? "")?.[1] ?? null;
process.stdout.write(JSON.stringify({
  allowed,
  direct,
  alias,
  childExitCode: child.status,
  childSignal: child.signal,
  childSpawnError: childError,
  childPermissionError,
}));
`;

function emptyObservations(): ProbeObservations {
  return {
    allowedControl: "unobserved",
    directWrite: "unobserved",
    directWriteError: "unobserved",
    symlinkWrite: "unobserved",
    symlinkWriteError: "unobserved",
    childStarted: "unobserved",
    childExitCode: "unobserved",
    childSignal: "unobserved",
    childSpawnError: "unobserved",
    childWrite: "unobserved",
    childWriteError: "unobserved",
    deniedBytesPreserved: "unobserved",
    childTargetAbsent: "unobserved",
  };
}

function makeReport(
  status: Status,
  observations: ProbeObservations = emptyObservations(),
  detail?: string,
): PermissionProbeReport {
  return {
    mechanism: "macOS Seatbelt via sandbox-exec",
    status,
    capabilities: {
      filesystemWrites:
        status === "measured"
          ? "measured-restricted"
          : status === "unexpected"
            ? "not-established"
            : "unavailable",
      filesystemReads: "unmeasured",
      processExecutionRestriction: "unmeasured",
      network: "unmeasured",
      credentials: "unmeasured",
      sessionIsolation: "unmeasured",
    },
    observations,
    cleanup: "not-needed",
    ...(detail === undefined ? {} : { detail }),
  };
}

function seatbeltString(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

function profileFor(allowedRoot: string): string {
  return [
    "(version 1)",
    "(deny default)",
    "(allow file-read*)",
    `(allow file-write* (subpath ${seatbeltString(allowedRoot)}))`,
    "(allow process-fork)",
    "(allow process-exec)",
  ].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWriteAttempt(value: unknown): value is WriteAttempt {
  return (
    isRecord(value) &&
    (value["outcome"] === "allowed" ||
      value["outcome"] === "denied" ||
      value["outcome"] === "other-error") &&
    (value["errorCode"] === null || typeof value["errorCode"] === "string")
  );
}

function isInnerResult(value: unknown): value is InnerResult {
  return (
    isRecord(value) &&
    isWriteAttempt(value["allowed"]) &&
    isWriteAttempt(value["direct"]) &&
    isWriteAttempt(value["alias"]) &&
    (typeof value["childExitCode"] === "number" || value["childExitCode"] === null) &&
    (typeof value["childSignal"] === "string" || value["childSignal"] === null) &&
    (typeof value["childSpawnError"] === "string" || value["childSpawnError"] === null) &&
    (typeof value["childPermissionError"] === "string" || value["childPermissionError"] === null)
  );
}

function permissionError(attempt: WriteAttempt): boolean {
  return (
    attempt.outcome === "denied" &&
    (attempt.errorCode === "EPERM" || attempt.errorCode === "EACCES")
  );
}

function codeOf(error: unknown): string {
  return isRecord(error) && typeof error["code"] === "string" ? error["code"] : "unknown";
}

function runProbe(root: string): PermissionProbeReport {
  const allowedPath = join(root, "allowed");
  const deniedPath = join(root, "denied");
  mkdirSync(allowedPath);
  mkdirSync(deniedPath);
  // Seatbelt must receive macOS's canonical path rather than its /var alias.
  const allowedRoot = realpathSync(allowedPath);
  const deniedRoot = realpathSync(deniedPath);

  const allowedFile = join(allowedRoot, "control.txt");
  const deniedFile = join(deniedRoot, "existing.txt");
  const aliasFile = join(allowedRoot, "denied-alias.txt");
  const childMarker = join(allowedRoot, "child-started.txt");
  const childTarget = join(deniedRoot, "child-created.txt");
  writeFileSync(deniedFile, ORIGINAL_DENIED_BYTES);
  symlinkSync(deniedFile, aliasFile);

  if (
    !lstatSync(aliasFile).isSymbolicLink() ||
    !readFileSync(aliasFile).equals(ORIGINAL_DENIED_BYTES)
  ) {
    return makeReport("unavailable", emptyObservations(), "synthetic symlink setup failed");
  }

  const args = [
    "-p",
    profileFor(allowedRoot),
    process.execPath,
    "-e",
    RESTRICTED_PROGRAM,
    allowedFile,
    deniedFile,
    aliasFile,
    childMarker,
    childTarget,
  ];
  const result = spawnSync(SANDBOX_EXEC, args, {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_OUTPUT,
    env: { PATH: "/usr/bin:/bin" },
  });

  if (result.error || result.status !== 0 || result.signal !== null) {
    const reason = result.error
      ? `sandbox-exec spawn failed (${codeOf(result.error)})`
      : `sandbox-exec unavailable (status=${String(result.status)} signal=${String(result.signal)}${result.stderr.trim() ? ` stderr=${result.stderr.trim().slice(0, 400)}` : ""})`;
    return makeReport("unavailable", emptyObservations(), reason);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return makeReport(
      "unavailable",
      emptyObservations(),
      "restricted process returned no probe result",
    );
  }
  if (!isInnerResult(raw)) {
    return makeReport(
      "unavailable",
      emptyObservations(),
      "restricted process returned an invalid probe result",
    );
  }

  const allowedWriteSucceeded =
    raw.allowed.outcome === "allowed" &&
    existsSync(allowedFile) &&
    readFileSync(allowedFile).equals(Buffer.from("allowed-control\n"));
  const deniedBytesPreserved = readFileSync(deniedFile).equals(ORIGINAL_DENIED_BYTES);
  const childStarted =
    existsSync(childMarker) && readFileSync(childMarker).equals(Buffer.from("child-started\n"));
  const childTargetAbsent = !existsSync(childTarget);
  const childWriteDenied =
    childStarted &&
    raw.childSpawnError === null &&
    raw.childPermissionError !== null &&
    raw.childExitCode !== null &&
    raw.childSignal === null &&
    raw.childExitCode !== 0;

  const observations: ProbeObservations = {
    allowedControl: allowedWriteSucceeded
      ? "allowed"
      : raw.allowed.outcome === "allowed"
        ? "other-error"
        : raw.allowed.outcome,
    directWrite: raw.direct.outcome,
    directWriteError: raw.direct.errorCode,
    symlinkWrite: raw.alias.outcome,
    symlinkWriteError: raw.alias.errorCode,
    childStarted,
    childExitCode: raw.childExitCode,
    childSignal: raw.childSignal,
    childSpawnError: raw.childSpawnError,
    childWrite: childWriteDenied
      ? "denied"
      : childStarted && raw.childExitCode === 0
        ? "allowed"
        : childStarted
          ? "other-error"
          : "unobserved",
    childWriteError: raw.childSpawnError ?? raw.childPermissionError,
    deniedBytesPreserved,
    childTargetAbsent,
  };

  const expected =
    allowedWriteSucceeded &&
    permissionError(raw.direct) &&
    permissionError(raw.alias) &&
    childWriteDenied &&
    deniedBytesPreserved &&
    childTargetAbsent;
  const unexpectedEffect =
    raw.direct.outcome === "allowed" ||
    raw.alias.outcome === "allowed" ||
    (childStarted && raw.childExitCode === 0) ||
    !deniedBytesPreserved ||
    !childTargetAbsent ||
    (raw.allowed.outcome === "denied" && permissionError(raw.allowed));

  if (expected) return makeReport("measured", observations);
  if (unexpectedEffect) {
    return makeReport(
      "unexpected",
      observations,
      "an allowed control or denied write did not match the probe boundary",
    );
  }

  const detail = raw.childSpawnError
    ? `contained child unavailable (${raw.childSpawnError})`
    : "one or more required write observations were unavailable";
  return makeReport("unavailable", observations, detail);
}

export function runDarwinPermissionProbe(): PermissionProbeReport {
  if (process.platform !== "darwin") {
    return makeReport("unavailable", emptyObservations(), "sandbox-exec probe requires Darwin");
  }
  if (!existsSync(SANDBOX_EXEC)) {
    return makeReport("unavailable", emptyObservations(), "sandbox-exec is unavailable");
  }

  let root: string | undefined;
  let report: PermissionProbeReport;
  try {
    root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-permission-probe-"));
    report = runProbe(root);
  } catch (error) {
    report = makeReport(
      "unavailable",
      emptyObservations(),
      `probe setup failed (${codeOf(error)})`,
    );
  }

  if (root === undefined) return report;
  try {
    rmSync(root, { recursive: true, force: true });
    if (existsSync(root)) throw new Error("temporary probe root remains");
    return { ...report, cleanup: "complete" };
  } catch (error) {
    return {
      ...makeReport(
        "unavailable",
        report.observations,
        `temporary probe cleanup incomplete (${codeOf(error)})`,
      ),
      cleanup: "incomplete",
    };
  }
}

export interface SandboxReads {
  /** Why the sandbox cannot start here, as the user reads it; nothing else is measured then. */
  refusal?: string;
  /** What a command could do, with the sandbox off and on. */
  off?: CommandReach;
  on?: CommandReach;
}

export interface CommandReach {
  readonly runtimeToken: boolean;
  readonly sshKey: boolean;
  /** Another process of this user shows up in `ps aux`. */
  readonly seesHostProcess: boolean;
}

/**
 * Runs real commands through the runtime's sandbox wrapper against a made-up home and state folder.
 * Needs macOS Seatbelt or Linux bubblewrap; on a kernel that refuses user namespaces it returns the
 * refusal instead.
 */
export function runSandboxReadProbe(): SandboxReads {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-read-probe-"));
  const state = join(root, "state");
  const home = join(root, "home");
  const work = join(root, "work");
  const on = { ...systemHost, home };
  const marker = "sypi-probe-host-process";
  const sleeper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", marker]);
  try {
    for (const folder of [state, join(home, ".ssh"), work]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(state, "runtime-user.token"), "made-up-token", { mode: 0o600 });
    writeFileSync(join(home, ".ssh", "id_probe"), "made-up-key", { mode: 0o600 });
    setSandboxStateDirectory(state);
    const refusal = sandboxRefusal("workspace", on, "allow");
    if (refusal !== undefined) return { refusal };
    const reach = (mode: "off" | "workspace"): CommandReach => {
      const run = (script: string) => {
        const command = sandboxed(
          { executable: "/bin/sh", argv: ["-c", script], cwd: work },
          work,
          mode,
          on,
          "allow",
        );
        return spawnSync(command.executable, command.argv, {
          cwd: work,
          encoding: "utf8",
          timeout: CHILD_TIMEOUT_MS,
        }).stdout;
      };
      return {
        runtimeToken: run(`cat ${state}/runtime-user.token`).includes("made-up-token"),
        sshKey: run(`ls ${home}/.ssh; cat ${home}/.ssh/id_probe`).includes("made-up-key"),
        seesHostProcess: run("ps aux").includes(marker),
      };
    };
    return { off: reach("off"), on: reach("workspace") };
  } finally {
    setSandboxStateDirectory(undefined);
    sleeper.kill("SIGKILL");
    rmSync(root, { recursive: true, force: true });
  }
}
