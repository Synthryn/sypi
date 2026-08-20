#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const CONTROL_ROOT = process.env.SYTUI_CONTROL_ROOT ?? "/Users/dev/Projects/SyTUI/orchestration";
const DEFAULT_OUTPUT = join(CONTROL_ROOT, "artifacts", "P4-05");
const REBUILD_COMMAND = "npm run sytui:build && npm run sytui:test";
const DISABLE_COMMAND = "SYTUI_DIRTY_RUNTIME=0";

const {
  DIRTY_EQUIVALENCE_CORPUS,
  DIRTY_EQUIVALENCE_REVISION,
  DIRTY_TRANSITION_COUNT,
  dirtyRuntimeDiagnostics,
  runDirtyEquivalence,
  runDirtyValueGate,
} = await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));

function fail(message) {
  process.stderr.write(`p4-05: ${message}\n`);
  process.exitCode = 1;
}

function parseArguments(argv) {
  let output = DEFAULT_OUTPUT;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--output") {
      output = resolve(argv[index + 1] ?? "");
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error(`unknown option ${argument}`);
    if (output === DEFAULT_OUTPUT) output = resolve(argument ?? "");
    else throw new Error("only one output directory may be supplied");
  }
  return output;
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function readP4Environment() {
  const path = join(CONTROL_ROOT, "artifacts", "P4-04", "environment-manifest.json");
  if (!existsSync(path)) {
    return {
      availability: "unavailable",
      dedicatedHost: false,
      reason:
        "P4-04 environment manifest is unavailable; dedicated runtime evidence cannot be claimed",
      timingGate: false,
    };
  }
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    const selected = Array.isArray(value?.environments)
      ? value.environments.find(
          (candidate) =>
            candidate?.availability === "available" &&
            candidate?.dedicatedHost === true &&
            candidate?.timingGate === true,
        )
      : undefined;
    if (selected === undefined) {
      return {
        availability: "unavailable",
        dedicatedHost: false,
        reason: "P4-04 has no timing-gated dedicated environment; dirty work remains disabled",
        timingGate: false,
      };
    }
    return {
      availability: "available",
      dedicatedHost: selected.dedicatedHost,
      reason: `using ${selected.environmentId}`,
      timingGate: selected.timingGate,
    };
  } catch (error) {
    return {
      availability: "unavailable",
      dedicatedHost: false,
      reason: `P4-04 environment manifest is malformed: ${error instanceof Error ? error.message : "unknown error"}`,
      timingGate: false,
    };
  }
}

function runtimeDiagnostics() {
  const p4Environment = readP4Environment();
  const enabled =
    process.env.SYTUI_DIRTY_RUNTIME === "1" && p4Environment.availability === "available";
  return dirtyRuntimeDiagnostics({
    availability: enabled ? "available" : "unavailable",
    dedicatedHost: enabled && p4Environment.dedicatedHost,
    disableCommand: DISABLE_COMMAND,
    enabled,
    reason: enabled
      ? p4Environment.reason
      : `${p4Environment.reason}; full rebuild diagnostics are required before admission`,
    rebuildCommand: REBUILD_COMMAND,
    timingGate: enabled && p4Environment.timingGate,
  });
}

function markdownReport(equivalence, value, output) {
  const generated = equivalence.generated;
  return `# P4-05 equivalence and value gate

## Result

- revision: ${DIRTY_EQUIVALENCE_REVISION}
- corpus transitions: ${equivalence.corpus.transitions}
- generated transitions: ${generated.transitions}
- corpus mismatches: ${equivalence.corpus.mismatches}
- generated mismatches: ${generated.mismatches}
- clean hash: \`${generated.cleanHash}\`
- dirty hash: \`${generated.dirtyHash}\`
- implementation evidence: ${equivalence.implementationStatus}
- implementation bound: ${equivalence.implementationBound ? "yes" : "no"}
- unavailable candidate paths: ${equivalence.unavailablePaths.join(", ")}
- value status: ${value.status}
- dirty admission: ${value.admitDirtyWork ? "enabled" : "disabled"}

The clean full render is the correctness reference. Dirty work is admitted only
after zero mismatches, two sparse workloads clearing the ${value.thresholds.sparseWinPercent}%
p95 or steady-state CPU threshold, and no common p95 or memory regression above
${value.thresholds.maxRegressionPercent}%.

## Runtime and recovery

- availability: ${value.availability}
- dedicated host: ${value.runtime.dedicatedHost ? "yes" : "no"}
- timing gate: ${value.runtime.timingGate ? "yes" : "no"}
- reason: ${value.runtime.reason}
- disable: \`${value.runtime.disableCommand}\`
- rebuild: \`${value.runtime.rebuildCommand}\`

${value.diagnostics.map((diagnostic) => `- ${diagnostic}`).join("\n")}

## Reproduce

\`\`\`sh
npm run sytui:build && node scripts/sytui/p4-05-artifacts.mjs -- --output ${output}
\`\`\`
`;
}

function writeBundle(output, files) {
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, `${basename(output)}.tmp-`));
  const replaced = [];
  try {
    mkdirSync(output, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      const temporaryPath = join(temporary, name);
      const target = join(output, name);
      writeFileSync(temporaryPath, content);
      renameSync(temporaryPath, target);
      replaced.push(name);
    }
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
  return replaced;
}

async function main() {
  const output = parseArguments(process.argv.slice(2));
  const equivalence = runDirtyEquivalence();
  const value = runDirtyValueGate({ equivalence, runtime: runtimeDiagnostics() });
  const equivalenceArtifact = {
    benchmarkRevision: DIRTY_EQUIVALENCE_REVISION,
    corpus: equivalence.corpus,
    generated: equivalence.generated,
    implementation: equivalence.implementation,
    implementationBound: equivalence.implementationBound,
    implementationStatus: equivalence.implementationStatus,
    candidatePaths: equivalence.candidatePaths,
    unavailablePaths: equivalence.unavailablePaths,
    schemaVersion: equivalence.schemaVersion,
    seed: equivalence.seed,
    status: equivalence.status,
    ticket: "P4-05",
    transitionCount: DIRTY_TRANSITION_COUNT,
  };
  const valueArtifact = {
    ...value,
    corpusSize: DIRTY_EQUIVALENCE_CORPUS.length,
    ticket: "P4-05",
  };
  const files = {
    "dirty-equivalence-report.json": `${JSON.stringify(equivalenceArtifact, null, 2)}\n`,
    "million-transition-report.md": markdownReport(equivalence, value, output),
    "value-gate-results.json": `${JSON.stringify(valueArtifact, null, 2)}\n`,
  };
  writeBundle(output, files);
  process.stdout.write(
    `${JSON.stringify({
      output,
      status: value.status,
      equivalenceHash: sha256Text(files["dirty-equivalence-report.json"]),
      transitionCount: DIRTY_TRANSITION_COUNT,
    })}\n`,
  );
}

try {
  await main();
} catch (error) {
  fail(error instanceof Error ? error.message : "unknown P4-05 failure");
}
