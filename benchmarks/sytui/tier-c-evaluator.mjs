import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const TSX_RUNNER = join(ROOT, "node_modules", "tsx", "dist", "cli.mjs");
const COMPONENT_ADAPTER = join(ROOT, "scripts/sytui/security-case-adapter.ts");
const RELEASE_ADAPTER = join(ROOT, "scripts/sytui/security-release-case.mjs");
const RELEASE_CASES = new Set([
  "notice-inherited-marker",
  "sbom-stale-manifest",
  "provenance-stale-artifact",
  "install-script-postinstall",
  "install-script-network",
]);
const COMPONENT_CASES = new Set([
  "class-escalation-component",
  "digest-swap-artifact",
  "identity-confusion-dispatch",
  "identity-confusion-manifest",
  "capability-race-task",
  "stale-generation-input",
  "stale-generation-output",
  "resource-flood-message",
  "resource-flood-scene",
  "control-injection-name",
  "control-injection-diagnostic",
  "runner-death-turn",
  "runner-death-cleanup",
]);
const SDK_CASES = new Set([
  "class-escalation-declarative",
  "digest-swap-resources",
  "license-invalid-expression",
  "provenance-unpinned-reference",
]);
const COMMIT_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return createHash("sha256").update(canonicalize(value)).digest("hex");
}

function fileDigest(path) {
  if (typeof path !== "string" || !existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function implementationSources(path) {
  if (path === null) return [];
  const paths = [path];
  if (path === COMPONENT_ADAPTER) {
    paths.push(
      join(ROOT, "packages/sytui-extension-host/src/contracts.ts"),
      join(ROOT, "packages/sytui-extension-host/src/policy.ts"),
      join(ROOT, "packages/sytui-extension-host/src/protocol.ts"),
      join(ROOT, "packages/sytui-extension-host/src/supervisor.ts"),
      join(ROOT, "packages/sytui-extension-sdk/src/declarative.ts"),
      join(ROOT, "packages/sytui-extension-sdk/src/index.ts"),
    );
  } else {
    paths.push(join(ROOT, "scripts/sytui/check-security.mjs"));
  }
  return paths.map((sourcePath) => ({
    path: sourcePath.slice(ROOT.length + 1),
    sha256: fileDigest(sourcePath),
  }));
}

function implementationEvidence(path) {
  const sources = implementationSources(path);
  const commit = process.env.SYTUI_COMMIT_SHA ?? process.env.GITHUB_SHA;
  return {
    commit: typeof commit === "string" && COMMIT_PATTERN.test(commit) ? commit : null,
    sources,
    digest: digest(sources),
  };
}

function commandFor(id) {
  if (RELEASE_CASES.has(id)) {
    return {
      command: [process.execPath, RELEASE_ADAPTER, "--case-id", id],
      implementation: RELEASE_ADAPTER,
    };
  }
  if (!COMPONENT_CASES.has(id) && !SDK_CASES.has(id)) return null;
  return {
    command: [process.execPath, TSX_RUNNER, COMPONENT_ADAPTER, "--case-id", id],
    implementation: COMPONENT_ADAPTER,
  };
}

function parseOutput(stdout) {
  const lines = stdout
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  try {
    return JSON.parse(lines.at(-1));
  } catch {
    return null;
  }
}

function bounded(value) {
  return value.length > 2048 ? `${value.slice(0, 2048)}...[truncated]` : value;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unavailableResult(seed, kind, command, implementation, reason) {
  const implementationEvidenceValue = implementationEvidence(implementation);
  const execution = {
    status: "blocked",
    reason,
    command,
    commandDigest: digest(command),
    implementationDigest: implementationEvidenceValue.digest,
    implementationCommit: implementationEvidenceValue.commit,
    implementationSources: implementationEvidenceValue.sources,
    exitCode: null,
    signal: null,
    stdout: "",
    stderr: "",
  };
  return {
    id: seed.id,
    kind,
    parser: { status: "blocked", execution: "production-boundary-command-unavailable" },
    security: {
      status: "blocked",
      execution: "production-boundary-command-unavailable",
      observed: null,
    },
    expected: isRecord(seed.expected) ? seed.expected : null,
    observed: null,
    status: "blocked",
    match: false,
    execution,
    executionDigest: digest(execution),
  };
}

export function executeSecurityCase(seed, kind) {
  if (!isRecord(seed) || typeof seed.id !== "string") {
    throw new Error("security case must have an id");
  }
  const selected = commandFor(seed.id);
  if (selected === null) {
    return unavailableResult(
      seed,
      kind,
      [],
      null,
      "no production boundary adapter is registered for this case",
    );
  }
  if (!existsSync(selected.implementation)) {
    return unavailableResult(
      seed,
      kind,
      selected.command,
      selected.implementation,
      "production boundary adapter is missing",
    );
  }
  if (selected.command[1] === TSX_RUNNER && !existsSync(TSX_RUNNER)) {
    return unavailableResult(
      seed,
      kind,
      selected.command,
      selected.implementation,
      "credentialless TypeScript runner is unavailable",
    );
  }
  const result = spawnSync(selected.command[0], selected.command.slice(1), {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, SYTUI_SECURITY_CASE_ID: seed.id },
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  const parsed = parseOutput(stdout);
  const implementationEvidenceValue = implementationEvidence(selected.implementation);
  const execution = {
    status:
      result.error !== undefined || result.status !== 0
        ? "failed"
        : parsed === null
          ? "blocked"
          : "passed",
    reason:
      result.error?.message ??
      (result.status !== 0
        ? `production boundary exited with ${result.status ?? "signal"}`
        : parsed === null
          ? "production boundary returned no JSON result"
          : "production boundary executed"),
    command: selected.command,
    commandDigest: digest(selected.command),
    implementationDigest: implementationEvidenceValue.digest,
    implementationCommit: implementationEvidenceValue.commit,
    implementationSources: implementationEvidenceValue.sources,
    exitCode: result.status,
    signal: result.signal,
    stdout: bounded(stdout),
    stderr: bounded(stderr),
  };
  if (execution.status !== "passed" || !isRecord(parsed) || !isRecord(parsed.observed)) {
    return {
      id: seed.id,
      kind,
      parser: {
        status: execution.status,
        execution: "production-boundary-command",
        exitCode: execution.exitCode,
      },
      security: {
        status: execution.status,
        execution: "production-boundary-command",
        observed: null,
      },
      expected: isRecord(seed.expected) ? seed.expected : null,
      observed: null,
      status: execution.status,
      match: false,
      execution,
      executionDigest: digest(execution),
    };
  }
  const observed = parsed.observed;
  const expected = isRecord(seed.expected) ? seed.expected : null;
  const match =
    expected !== null &&
    observed.outcome === expected.outcome &&
    observed.code === expected.code &&
    observed.stateMutation === expected.stateMutation &&
    observed.authority === expected.authority;
  return {
    id: seed.id,
    kind,
    parser: {
      status: "passed",
      execution: "production-boundary-command",
      exitCode: execution.exitCode,
    },
    security: { status: "passed", execution: "production-boundary-command", observed },
    expected,
    observed,
    status: match ? "passed" : "failed",
    match,
    execution,
    executionDigest: digest(execution),
  };
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const fixture = JSON.parse(
      readFileSync(
        join(ROOT, "packages/sytui-testing/test/fixtures/adversarial-security-cases.json"),
        "utf8",
      ),
    );
    if (!isRecord(fixture) || !Array.isArray(fixture.corpus)) {
      throw new Error("adversarial corpus is not executable");
    }
    const executions = fixture.corpus.map((entry) =>
      executeSecurityCase(entry, "adversarial-security"),
    );
    process.stdout.write(`${JSON.stringify({ executions }, null, 2)}\n`);
    if (executions.some((execution) => execution.status !== "passed")) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(
      `tier-c-evaluator: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
