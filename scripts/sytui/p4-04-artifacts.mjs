#!/usr/bin/env node

import { createHash } from "node:crypto";
import { cpus, homedir, platform as osPlatform, release, totalmem } from "node:os";
import { performance } from "node:perf_hooks";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_STATE_ROOT = join(homedir(), ".sypi");
const CONTROL_ROOT = configuredControlRoot();
const ARTIFACT_ROOT = join(CONTROL_ROOT, "artifacts", "P4-04");
const NEXT_DEDICATED_COMMAND = `npm run sytui:build && node scripts/sytui/p4-04-artifacts.mjs -- --manifest ${join(ARTIFACT_ROOT, "environment-manifest.json")}`;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_ADAPTER_ITEMS = 65_536;

function canonicalRoot(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${label} must be an absolute canonical directory`);
  }
  const root = resolve(value);
  let current = root;
  while (true) {
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        const parent = dirname(current);
        if (parent === current) {
          throw new Error(`${label} has no existing parent directory`, { cause: error });
        }
        current = parent;
        continue;
      }
      throw error;
    }
    if (stats.isSymbolicLink()) throw new Error(`${label} must not contain symbolic links`);
    if (!stats.isDirectory()) throw new Error(`${label} must be a directory`);
    const parent = dirname(current);
    if (parent === current) return root;
    current = parent;
  }
}

function configuredControlRoot(environment = process.env) {
  const configured = environment.SYTUI_CONTROL_ROOT;
  const stateRoot = environment.SYPI_CODING_AGENT_DIR ?? DEFAULT_STATE_ROOT;
  return canonicalRoot(configured ?? stateRoot, "SYTUI_CONTROL_ROOT");
}

function outputRoot(value) {
  return canonicalRoot(value, "P4-04 output root");
}

const { createDedicatedEnvironmentManifest, MIN_TIMING_SAMPLES, runDedicatedBenchmarks } =
  await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));
const { serializeCanonicalJson, sha256Text } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-spec/dist/index.js"))
);
const { SelectionController, VirtualizationController } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-controllers/dist/index.js"))
);
const { Text, jsx, mount } = await import(
  pathToFileURL(join(ROOT, "packages/sytui-jsx/dist/index.js"))
);

function fail(message) {
  process.stderr.write(`p4-04: ${message}\n`);
  process.exitCode = 1;
}

function parseArguments(argv) {
  let output = ARTIFACT_ROOT;
  let manifest = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--output requires an absolute directory");
      }
      output = outputRoot(value);
      index += 1;
      continue;
    }
    if (argument === "--manifest") {
      manifest = resolve(argv[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error(`unknown option ${argument}`);
    if (output === ARTIFACT_ROOT) output = outputRoot(argument ?? "");
    else throw new Error("only one output directory may be supplied");
  }
  return { manifest, output };
}

function hashFile(path) {
  if (!existsSync(path)) return sha256Text(`missing:${path}`);
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function routeHash() {
  return sha256Text(
    serializeCanonicalJson({
      routeId: "headless-memory",
      topology: "scene-admission -> retained-host -> CellFrame",
      terminal: false,
      network: false,
    }),
  );
}

function artifactHash() {
  return sha256Text(
    serializeCanonicalJson({
      packageLock: hashFile(join(ROOT, "package-lock.json")),
      benchmark: hashFile(join(ROOT, "packages/sytui-testing/src/benchmarks.ts")),
      dedicated: hashFile(join(ROOT, "packages/sytui-testing/src/dedicated-benchmarks.ts")),
    }),
  );
}

function implementationBinding(environment) {
  return {
    implementationHash: environment.artifactHash,
    implementationId: "sytui-typescript-reference",
    sourcePaths: [
      "package-lock.json",
      "packages/sytui-testing/src/benchmarks.ts",
      "packages/sytui-testing/src/dedicated-benchmarks.ts",
    ],
  };
}

function currentHost() {
  const architecture = process.arch;
  const platform = process.platform;
  return {
    architecture,
    cpu: cpus()[0]?.model ?? "unknown cpu",
    memoryBytes: totalmem(),
    os: `${platform} ${osPlatform()} ${release()}`,
    platform,
  };
}

function unavailableEnvironment(environmentId, platform, architecture, nextCommand) {
  const unavailableHash = sha256Text(`unavailable:${environmentId}`);
  return {
    availability: "unavailable",
    allocator: "unavailable; host not present",
    clockMetadata: {
      resolutionMicros: null,
    },
    dedicatedHost: false,
    environment: {
      architecture,
      artifactHash: unavailableHash,
      clock: "monotonic clock not observed; timing gate disabled",
      compiler: "unavailable; host not present",
      cpu: "unavailable; host not present",
      environmentId,
      memoryBytes: 1,
      os: `${platform} unavailable; host not present`,
      powerPolicy: "unavailable; host not present",
      routeHash: unavailableHash,
      runtime: "unavailable; host not present",
    },
    limitations: [
      `no ${platform} ${architecture} host is available on this machine`,
      "correctness and performance evidence are blocked until the host is provisioned",
    ],
    nextCommand,
    route: {
      routeHash: unavailableHash,
      routeId: "unavailable",
      topology: "unavailable",
    },
    thermalPolicy: "unavailable; host not present",
    timingGate: false,
  };
}

function localEnvironment(host) {
  const id = `${host.platform}-${host.architecture}-local-diagnostic`;
  const route = routeHash();
  const artifact = artifactHash();
  return {
    availability: "conditional",
    allocator: "V8/Node default allocator; diagnostic only",
    dedicatedHost: false,
    environment: {
      architecture: host.architecture,
      artifactHash: artifact,
      clock: "performance.now monotonic; wall clock excluded; traces disabled",
      compiler: "TypeScript native-free reference",
      cpu: host.cpu,
      environmentId: id,
      memoryBytes: host.memoryBytes,
      os: host.os,
      powerPolicy: "not pinned; diagnostic only",
      routeHash: route,
      runtime: `Node ${process.versions.node}`,
    },
    limitations: [
      "local host is not dedicated; timing gate is disabled",
      "power and thermal policy are not pinned; measurements are diagnostic only",
      "shared CI and wall-clock timing cannot decide language or architecture",
    ],
    nextCommand: NEXT_DEDICATED_COMMAND,
    route: {
      routeHash: route,
      routeId: "headless-memory",
      topology: "scene-admission -> retained-host -> CellFrame",
    },
    thermalPolicy: "not exposed; diagnostic only",
    timingGate: false,
  };
}

function makeWindowsDiagnostic(host) {
  const isWindows = host.platform === "win32" && host.architecture === "x64";
  return {
    availability: isWindows ? "conditional" : "unavailable",
    correctness: isWindows ? "available" : "unavailable",
    limitations: isWindows
      ? ["Windows correctness diagnostics are local and are not a dedicated performance claim"]
      : ["no Windows x64 host is available; correctness/diagnostic measurement is blocked"],
    nextCommand: "pwsh -NoProfile -File scripts/sytui/p4-04-windows-diagnostics.ps1",
    performance: "unavailable",
    platform: "windows-x64",
    source: isWindows ? "local process/platform diagnostics" : "capability probe",
  };
}

function localManifest() {
  const host = currentHost();
  const local = localEnvironment(host);
  const linux =
    host.platform === "linux" && host.architecture === "x64"
      ? local
      : unavailableEnvironment("linux-x64-dedicated", "linux", "x64", NEXT_DEDICATED_COMMAND);
  const darwin =
    host.platform === "darwin" && host.architecture === "arm64"
      ? local
      : unavailableEnvironment("darwin-arm64-dedicated", "darwin", "arm64", NEXT_DEDICATED_COMMAND);
  return createDedicatedEnvironmentManifest([linux, darwin], makeWindowsDiagnostic(host));
}

function readManifest(path) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("manifest must be a JSON object");
  }
  return value;
}

function baselineCorrectness() {
  const path = join(CONTROL_ROOT, "artifacts", "P1-10", "W00-W04-W07-W09.json");
  if (!existsSync(path)) return undefined;
  const value = JSON.parse(readFileSync(path, "utf8"));
  if (
    !Array.isArray(value.records) ||
    value.records.some((record) => !Array.isArray(record?.caseResults))
  ) {
    return undefined;
  }
  const expected = {};
  for (const record of value.records) {
    const workload = record?.workloadId;
    const hash = record?.result?.correctnessHash;
    if (typeof workload === "string" && typeof hash === "string" && SHA256_PATTERN.test(hash)) {
      expected[workload] = hash;
    }
  }
  return expected;
}

function adapterProbe() {
  return (nodeCount, visibleCount = nodeCount, itemText = (index) => `item-${index}`) => {
    const renderedCount = Math.min(nodeCount, visibleCount);
    let state = { nodeCount };
    const listeners = [];
    const source = {
      dispose: () => {
        listeners.length = 0;
      },
      getSnapshot: () => state,
      render: (current) =>
        jsx("view", {
          children: Array.from({ length: Math.min(current.nodeCount, renderedCount) }, (_, index) =>
            Text({ text: itemText(index), selectable: index === 0 }),
          ),
          label: "benchmark adapter",
        }),
      subscribe: (listener) => {
        listeners.push(listener);
        return () => {
          const index = listeners.indexOf(listener);
          if (index >= 0) listeners.splice(index, 1);
        };
      },
    };
    const app = mount(source, { maxRequests: 32 });
    const handle = app.handle("item-0");
    handle.focus();
    handle.measure();
    handle.command("item.activate");
    state = { nodeCount: nodeCount + 1 };
    for (const listener of listeners) listener();
    const selection = new SelectionController({
      items: Array.from({ length: Math.min(32, nodeCount) }, (_, index) => ({
        id: `item-${index}`,
        label: `item ${index}`,
      })),
    });
    selection.dispatch({ kind: "keyboard", key: "ArrowDown" });
    const virtualization = new VirtualizationController({
      itemCount: nodeCount,
      overscan: 4,
      viewportSize: 40,
    });
    virtualization.scrollTo(Math.floor(nodeCount / 2));
    const requests = app.drainRequests();
    const result = {
      correctness: {
        activeIndex: selection.snapshot.activeIndex,
        childCount: app.element.children.length,
        requests: requests.map((request) => request.kind),
        virtualRange: [virtualization.snapshot.start, virtualization.snapshot.end],
      },
      counters: {
        allocations: renderedCount + selection.snapshot.items.length,
        bytes: JSON.stringify(app.element).length,
        cellsScanned: app.element.children.length * 4,
        changedCells: app.element.children.length,
        nodesVisited: renderedCount,
        queuePeak: 0,
        writeCalls: 1,
      },
    };
    app.dispose();
    selection.dispose();
    virtualization.dispose();
    return result;
  };
}

const CASE_TEXT = Object.freeze({
  ascii: "plain ASCII text",
  "ambiguous-width": "·─┼",
  cjk: "界面",
  combining: "cafe\u0301",
  "emoji-zwj": "👨‍👩‍👧‍👦",
  indic: "नमस्ते",
  "mixed-bidi": "left שלום right",
});

function caseNodeCount(workloadId, benchmarkCase) {
  switch (workloadId) {
    case "W00":
    case "W04":
    case "W07":
    case "W10":
    case "W11":
      return 1;
    case "W01":
    case "W09":
      return benchmarkCase.cardinality;
    case "W02":
      return 5_000;
    case "W03":
    case "W06":
      return benchmarkCase.cardinality;
    case "W05":
    case "W08":
      return Math.max(1, benchmarkCase.cardinality);
  }
}

function caseText(benchmarkCase) {
  return CASE_TEXT[benchmarkCase.caseId] ?? `${benchmarkCase.caseId} item`;
}

function caseVisibleCount(workloadId, benchmarkCase, chunkSize) {
  if (workloadId === "W02") {
    return Math.max(1, Math.floor((chunkSize * benchmarkCase.cardinality) / 100));
  }
  return Math.min(chunkSize, 64);
}

function productionCaseRunner() {
  const probe = adapterProbe();
  return (workloadId, benchmarkCase) => {
    let remaining = caseNodeCount(workloadId, benchmarkCase);
    const chunks = [];
    const started = performance.now();
    while (remaining > 0) {
      const chunkSize = Math.min(remaining, MAX_ADAPTER_ITEMS);
      chunks.push(
        probe(chunkSize, caseVisibleCount(workloadId, benchmarkCase, chunkSize), () =>
          caseText(benchmarkCase),
        ),
      );
      remaining -= chunkSize;
    }
    const elapsedMicros = Math.max(0, Math.round((performance.now() - started) * 1_000));
    const counters = {
      allocations: chunks.reduce((total, chunk) => total + chunk.counters.allocations, 0),
      bytes: chunks.reduce((total, chunk) => total + chunk.counters.bytes, 0),
      cellsScanned: chunks.reduce((total, chunk) => total + chunk.counters.cellsScanned, 0),
      changedCells: chunks.reduce((total, chunk) => total + chunk.counters.changedCells, 0),
      nodesVisited: chunks.reduce((total, chunk) => total + chunk.counters.nodesVisited, 0),
      queuePeak: chunks.reduce((peak, chunk) => Math.max(peak, chunk.counters.queuePeak), 0),
      writeCalls: chunks.reduce((total, chunk) => total + chunk.counters.writeCalls, 0),
    };
    return {
      correctness: {
        adapter: chunks.map((chunk) => chunk.correctness),
        cardinality: benchmarkCase.cardinality,
        caseId: benchmarkCase.caseId,
        workloadId,
      },
      counters,
      phases: {
        adapter: elapsedMicros,
        admission: 0,
        composition: 0,
        interaction: 0,
        layout: 0,
        unicode: 0,
      },
    };
  };
}

function resultArtifact(report) {
  return {
    benchmarkRevision: report.benchmarkRevision,
    correctnessHash: report.correctnessHash,
    dedicatedHost: report.dedicatedHost,
    environmentId: report.environmentId,
    limitations: report.limitations,
    manifestHash: report.manifestHash,
    records: report.records,
    rollback: report.rollback,
    schemaVersion: report.schemaVersion,
    status: report.status,
    ticket: report.ticket,
    timingGate: report.timingGate,
    tracesEnabled: report.tracesEnabled,
  };
}

function resourceArtifact(report) {
  return {
    benchmarkRevision: report.benchmarkRevision,
    environmentId: report.environmentId,
    manifestHash: report.manifestHash,
    records: report.resourceCounters,
    schemaVersion: 1,
    timingGate: report.timingGate,
    tracesEnabled: report.tracesEnabled,
    ticket: report.ticket,
  };
}

function requireNativeTimingEvidence(report) {
  if (report.timingGate !== true || report.status !== "available") {
    throw new Error(
      "P4-04 native-gate artifacts require an available dedicated timing gate and complete case evidence",
    );
  }
}

function reproduction(environment, output) {
  const command = `npm run sytui:build && node scripts/sytui/p4-04-artifacts.mjs -- --output ${output}`;
  const names = environment.environments
    .map((candidate) => `${candidate.environmentId}: ${candidate.availability}`)
    .join(", ");
  return `# P4-04 benchmark reproduction

## Contract

- revision: ${environment.benchmarkRevision}
- manifest hash: ${environment.manifestHash}
- environments: ${names}
- traces: disabled for timing gates
- wall-clock timing: excluded unless a pinned manifest explicitly enables a dedicated host

## Reproduce

\`\`\`sh
${command}
\`\`\`

The runner writes \`environment-manifest.json\`, \`W00-W11-results.json\`,
\`benchmark-repro.md\`, and \`resource-counters.json\` transactionally. Invalid
manifests, duplicate workloads, missing adapter proof, correctness mismatches,
and unpinned timing inputs stop before the existing output is replaced.

## Workloads

W00-W11 timing evidence runs each canonical case through the native-free JSX,
controller, and adapter path. Large cardinalities are processed in bounded
chunks, and each case retains its own correctness and resource evidence; no
aggregate sample stream is promoted to multiple cases. Correctness hashes
remain useful when timing is conditional; no conditional result is a performance
claim.

## Capability limitations

${environment.environments
  .flatMap((candidate) =>
    candidate.limitations.map((limitation) => `- ${candidate.environmentId}: ${limitation}`),
  )
  .join("\n")}

Windows diagnostics: ${environment.windowsDiagnostics.nextCommand}
`;
}

const DEFAULT_BUNDLE_IO = Object.freeze({
  copyDirectory(source, target) {
    for (const entry of readdirSync(source, { withFileTypes: true })) {
      cpSync(join(source, entry.name), join(target, entry.name), {
        force: true,
        recursive: true,
      });
    }
  },
  exists: existsSync,
  mkdir: mkdirSync,
  mkdtemp: mkdtempSync,
  remove: rmSync,
  rename: renameSync,
  write: writeFileSync,
});

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function causedError(message, cause) {
  const error = new Error(message);
  error.cause = cause;
  return error;
}

function cleanupBundlePath(path, io) {
  try {
    if (!io.exists(path)) return null;
    io.remove(path, { force: true, recursive: true });
    return null;
  } catch (error) {
    return error;
  }
}

export function writeBundle(output, files, ioOverrides = {}) {
  const io = { ...DEFAULT_BUNDLE_IO, ...ioOverrides };
  const parent = dirname(output);
  io.mkdir(parent, { recursive: true });
  const temporary = io.mkdtemp(join(parent, `${basename(output)}.tmp-`));
  let backup;
  try {
    backup = io.mkdtemp(join(parent, `${basename(output)}.baseline-`));
  } catch (cause) {
    const cleanupError = cleanupBundlePath(temporary, io);
    if (cleanupError !== null) {
      throw causedError(
        `bundle setup failed and temporary directory was retained at ${temporary}: ${errorMessage(cause)}; cleanup failed: ${errorMessage(cleanupError)}`,
        cause,
      );
    }
    throw cause;
  }

  let backupOwned = false;
  let installed = false;
  let failure = null;
  try {
    if (io.exists(output)) {
      io.copyDirectory(output, temporary);
    }
    const placeholderCleanupError = cleanupBundlePath(backup, io);
    if (placeholderCleanupError !== null) {
      throw causedError(
        `bundle could not prepare its baseline at ${backup}: ${errorMessage(placeholderCleanupError)}`,
        placeholderCleanupError,
      );
    }
    if (io.exists(output)) {
      io.rename(output, backup);
      backupOwned = true;
    }
    for (const [name, content] of Object.entries(files)) {
      io.write(join(temporary, name), content);
    }
    io.rename(temporary, output);
    installed = true;
  } catch (cause) {
    failure = cause;
  }

  if (failure === null && backupOwned) {
    const backupCleanupError = cleanupBundlePath(backup, io);
    if (backupCleanupError !== null) {
      failure = causedError(
        `bundle installed but the previous bundle was retained at ${backup}: ${errorMessage(backupCleanupError)}`,
        backupCleanupError,
      );
    } else {
      backupOwned = false;
    }
  }

  if (failure !== null && backupOwned) {
    let rollbackError = null;
    if (installed) {
      rollbackError = cleanupBundlePath(output, io);
      if (rollbackError === null) installed = false;
    }
    if (rollbackError === null) {
      try {
        io.rename(backup, output);
        backupOwned = false;
      } catch (cause) {
        rollbackError = cause;
      }
    }
    if (rollbackError !== null) {
      failure = causedError(
        `bundle rollback failed; last accepted bundle retained at ${backup}: ${errorMessage(rollbackError)}`,
        rollbackError,
      );
    }
  }

  const temporaryCleanupError = cleanupBundlePath(temporary, io);
  if (failure !== null) {
    if (temporaryCleanupError !== null) {
      failure = causedError(
        `${errorMessage(failure)}; temporary directory was retained at ${temporary}: ${errorMessage(temporaryCleanupError)}`,
        failure,
      );
    }
    throw failure;
  }
  if (temporaryCleanupError !== null) {
    throw causedError(
      `bundle installed but temporary directory was retained at ${temporary}: ${errorMessage(temporaryCleanupError)}`,
      temporaryCleanupError,
    );
  }
}

export { canonicalRoot, configuredControlRoot, parseArguments };

async function main() {
  const parsed = parseArguments(process.argv.slice(2));
  const manifest = parsed.manifest === null ? localManifest() : readManifest(parsed.manifest);
  const selected =
    manifest.environments.find((candidate) => candidate.availability !== "unavailable") ??
    manifest.environments[0];
  if (selected === undefined) throw new Error("manifest has no environments");
  const report = runDedicatedBenchmarks({
    adapterProbe: adapterProbe(),
    ...(selected.timingGate ? { caseRunner: productionCaseRunner() } : {}),
    environmentId: selected.environmentId,
    expectedCorrectness: baselineCorrectness(),
    implementation: implementationBinding(selected),
    manifest,
    samples: selected.timingGate ? MIN_TIMING_SAMPLES : 1,
    warmup: 0,
  });
  requireNativeTimingEvidence(report);
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
  const resultsText = `${JSON.stringify(resultArtifact(report), null, 2)}\n`;
  const resourcesText = `${JSON.stringify(resourceArtifact(report), null, 2)}\n`;
  const reproText = reproduction(manifest, parsed.output);
  writeBundle(parsed.output, {
    "W00-W11-results.json": resultsText,
    "benchmark-repro.md": reproText,
    "environment-manifest.json": manifestText,
    "resource-counters.json": resourcesText,
  });
  process.stdout.write(
    `${JSON.stringify({ output: parsed.output, status: report.status, correctnessHash: report.correctnessHash })}\n`,
  );
}

function isMainModule() {
  const entry = process.argv[1];
  return entry !== undefined && existsSync(entry)
    ? realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
    : false;
}

if (isMainModule()) {
  try {
    await main();
  } catch (error) {
    fail(error instanceof Error ? error.message : "unknown P4-04 failure");
  }
}
