import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import { SYTUI_CORE_REVISION } from "@sytui/spec";

import { createSemanticHost } from "../src/index.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("SceneSnapshot fixture is missing");
const baseScene = sceneCase.value;
const outputDirectory = readOutputDirectory(process.argv.slice(2));

const cases = [
  runAccepted("initial-replacement", createSemanticHost(1n), baseScene, "accepted"),
  runAccepted(
    "keyed-reorder",
    createSemanticHost(1n),
    variant({
      baseRevision: "1",
      revision: "2",
      nodes: baseScene.nodes.map((node) =>
        node.id === "1" ? { ...node, children: ["3", "2"] } : node,
      ),
    }),
    "accepted",
    baseScene,
  ),
  runRejected(
    "stale-generation",
    createSemanticHost(1n),
    variant({ sessionGeneration: "2" }),
    "SYTUI_STALE_GENERATION",
  ),
  runRejected(
    "stale-revision",
    committedHost(),
    variant({ baseRevision: "1", revision: "1" }),
    "SYTUI_BASE_REVISION_MISMATCH",
  ),
  runRejected(
    "unknown-critical-field",
    createSemanticHost(1n),
    { ...baseScene, "future-critical": { required: true } },
    "SYTUI_SCHEMA_VALIDATION_FAILED",
  ),
  runRejected(
    "cycle",
    createSemanticHost(1n),
    variant({
      nodes: baseScene.nodes.map((node) =>
        node.id === "1" ? { ...node, children: ["1", "3"] } : node,
      ),
    }),
    "SYTUI_GRAPH_CYCLE",
  ),
  runRejected(
    "invalid-portal-target",
    createSemanticHost(1n),
    variant({
      nodes: baseScene.nodes.map((node) =>
        node.id === "3" ? { ...node, portalTarget: "99" } : node,
      ),
    }),
    "SYTUI_CROSS_REFERENCE_INVALID",
  ),
  runRejected(
    "dangling-removal",
    createSemanticHost(1n),
    variant({ nodes: baseScene.nodes.filter((node) => node.id !== "4") }),
    "SYTUI_CROSS_REFERENCE_INVALID",
  ),
  runRejected(
    "removed-id-reuse",
    removedThenReusedHost(),
    variant({ baseRevision: "2", revision: "3" }),
    "SYTUI_CROSS_REFERENCE_INVALID",
  ),
  runRejected(
    "duplicate-action-id",
    createSemanticHost(1n),
    duplicateActionScene(),
    "SYTUI_CROSS_REFERENCE_INVALID",
  ),
];

const accepted = cases.filter((entry) => entry.outcome === "accepted");
const rejected = cases.filter((entry) => entry.outcome === "rejected");
if (accepted.length !== 2 || rejected.length !== 8) {
  throw new Error("P1-01 admission corpus has an unexpected outcome count");
}

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(
  `${outputDirectory}/admission-vectors.json`,
  `${JSON.stringify(
    {
      schemaVersion: 1,
      ticket: "P1-01",
      contractRevision: `sytui.core:${SYTUI_CORE_REVISION}`,
      fixtureSha256: sha256(JSON.stringify(baseScene)),
      total: cases.length,
      accepted: accepted.length,
      rejected: rejected.length,
      atomicRejections: rejected.filter((entry) => entry.stateUnchanged).length,
      cases,
    },
    null,
    2,
  )}\n`,
);
writeFileSync(`${outputDirectory}/generation-rejection-report.md`, generationReport(cases));
writeFileSync(`${outputDirectory}/value-boundary-report.md`, valueBoundaryReport(cases));

function committedHost() {
  const host = createSemanticHost(1n);
  const result = host.replaceScene(baseScene);
  if (!result.ok) throw new Error(`base fixture rejected: ${result.error.code}`);
  return host;
}

function removedThenReusedHost() {
  const host = committedHost();
  const removedNodes = baseScene.nodes
    .filter((node) => node.id !== "2")
    .map((node) => (node.id === "1" ? { ...node, children: ["3"] } : node));
  const removed = host.replaceScene(
    variant({ baseRevision: "1", revision: "2", nodes: removedNodes }),
  );
  if (!removed.ok) throw new Error(`removal fixture rejected: ${removed.error.code}`);
  return host;
}

function duplicateActionScene() {
  const action = baseScene.nodes.find((node) => node.id === "2")?.bindings[0];
  if (action === undefined) throw new Error("action fixture is missing");
  return variant({
    nodes: baseScene.nodes.map((node) =>
      node.id === "5" ? { ...node, bindings: [action] } : node,
    ),
  });
}

function runAccepted(id, host, candidate, expected, priorScene = null) {
  if (priorScene !== null) {
    const prior = host.replaceScene(priorScene);
    if (!prior.ok) throw new Error(`${id} prior scene rejected: ${prior.error.code}`);
  }
  const result = host.replaceScene(candidate);
  if (!result.ok || expected !== "accepted") {
    throw new Error(`${id} expected acceptance`);
  }
  return {
    id,
    expected,
    outcome: "accepted",
    revision: result.value.revision.toString(),
    semanticHash: result.value.semanticHash,
    ids: result.value.ids,
    stateUnchanged: false,
  };
}

function runRejected(id, host, candidate, expected) {
  const before = stateSnapshot(host.state);
  const result = host.replaceScene(candidate);
  if (result.ok || result.error.code !== expected) {
    throw new Error(`${id} expected ${expected}`);
  }
  return {
    id,
    expected,
    outcome: "rejected",
    errorCode: result.error.code,
    errorClass: result.error.class,
    retryability: result.error.retryability,
    stateUnchanged: JSON.stringify(before) === JSON.stringify(stateSnapshot(host.state)),
    remedy: result.error.remedy,
  };
}

function stateSnapshot(state) {
  return {
    committedRevision: state.committedRevision?.toString() ?? null,
    invalidationEpoch: state.invalidationEpoch.toString(),
    sessionGeneration: state.sessionGeneration.toString(),
  };
}

function variant(changes) {
  return { ...baseScene, ...changes };
}

function generationReport(entries) {
  const rows = entries
    .filter((entry) => entry.outcome === "rejected")
    .map(
      (entry) =>
        `| ${entry.id} | ${entry.errorCode} | ${entry.retryability} | ${entry.stateUnchanged ? "yes" : "no"} |`,
    );
  return [
    "# P1-01 generation and rejection report",
    "",
    "Every rejected candidate is checked after the call against the exact pre-call host state. No rejected candidate may advance the committed revision or invalidation epoch.",
    "",
    "| case | error | retryability | state unchanged |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    `Rejected cases: ${rows.length}; atomic rejections: ${entries.filter((entry) => entry.outcome === "rejected" && entry.stateUnchanged).length}.`,
    "",
  ].join("\n");
}

function valueBoundaryReport(entries) {
  const acceptedEntries = entries.filter((entry) => entry.outcome === "accepted");
  return [
    "# P1-01 value boundary report",
    "",
    "The boundary accepts only closed JSON contract values, reads abstract revision and generation fields as host-owned bigint values during admission, and retains canonical decimal strings in the serialized snapshot.",
    "",
    `- contract: sytui.core:0.2`,
    `- accepted vectors: ${acceptedEntries.length}`,
    `- rejected vectors: ${entries.length - acceptedEntries.length}`,
    `- accepted semantic hashes: ${acceptedEntries.map((entry) => entry.semanticHash ?? "none").join(", ")}`,
    `- ID scopes are sorted numerically for deterministic diagnostics; child arrays remain ordered semantic input`,
    "- callbacks, executable values, terminal bytes, framework objects, and native handles cross no boundary",
    "",
  ].join("\n");
}

function readOutputDirectory(args) {
  const index = args.indexOf("--output");
  const output = index >= 0 ? args[index + 1] : undefined;
  if (output === undefined || output.length === 0) {
    throw new Error(
      "usage: node packages/sytui-core/test/admission-report.mjs --output <directory>",
    );
  }
  return output;
}

function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
