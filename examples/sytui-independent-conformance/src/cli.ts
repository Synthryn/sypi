import { readJsonFile, prettyJson, type JsonObject } from "./json.js";
import { nodeFileSystem, nodeProcess } from "./node-runtime.js";
import {
  solveCorpus,
  solveRecoveryCorpus,
  type CorpusReport,
  type RecoveryReport,
  type RecoveryResult,
  type VectorResult,
} from "./solver.js";

const FIXTURES = {
  semantic: new URL("../fixtures/semantic-snapshots.json", import.meta.url),
  layout: new URL("../fixtures/layout-vectors.json", import.meta.url),
  frames: new URL("../fixtures/cell-frames.json", import.meta.url),
  transactions: new URL("../fixtures/transactions.json", import.meta.url),
  recovery: new URL("../fixtures/recovery-traces.json", import.meta.url),
} as const;

const ARTIFACTS = new URL("../artifacts/", import.meta.url);

export async function main(): Promise<void> {
  const fixtures = {
    semantic: await readJsonFile(FIXTURES.semantic),
    layout: await readJsonFile(FIXTURES.layout),
    frames: await readJsonFile(FIXTURES.frames),
    transactions: await readJsonFile(FIXTURES.transactions),
  } as const;
  const corpus = solveCorpus(fixtures);
  const recoveryFixture = await readJsonFile(FIXTURES.recovery);
  const recovery = solveRecoveryCorpus(recoveryFixture);
  await nodeFileSystem.mkdir(ARTIFACTS, { recursive: true });
  await nodeFileSystem.writeFile(
    new URL("vector-agreement.json", ARTIFACTS),
    `${prettyJson(vectorArtifact(corpus))}\n`,
    "utf8",
  );
  await nodeFileSystem.writeFile(
    new URL("recovery-agreement.json", ARTIFACTS),
    `${prettyJson(recoveryArtifact(recovery))}\n`,
    "utf8",
  );
  await nodeFileSystem.writeFile(
    new URL("independent-oracle-report.md", ARTIFACTS),
    reportMarkdown(corpus, recovery),
    "utf8",
  );
  await nodeFileSystem.writeFile(
    new URL("algorithm-provenance.md", ARTIFACTS),
    provenanceMarkdown(corpus, recovery),
    "utf8",
  );
  writeText(
    nodeProcess.stdout,
    `sytui independent oracle: ${total(corpus)} vectors, ${recovery.scenarios.length} recovery scenarios prepared\n`,
  );
}

function vectorArtifact(corpus: CorpusReport): JsonObject {
  return {
    artifactKind: "independent-vector-agreement",
    format: "sytui-independent-v0",
    preparationOnly: true,
    fixtureIdentity: corpus.fixtureIdentity,
    vectors: {
      semantic: corpus.semantic.map(vectorJson),
      layout: corpus.layout.map(vectorJson),
      cellFrames: corpus.frames.map(vectorJson),
      transactions: corpus.transactions.map(vectorJson),
    },
    counts: {
      semantic: corpus.semantic.length,
      layout: corpus.layout.length,
      cellFrames: corpus.frames.length,
      transactions: corpus.transactions.length,
      agreed: agreed(corpus),
      mismatches: mismatches(corpus),
    },
  };
}

function vectorJson(vector: VectorResult): JsonObject {
  return {
    id: vector.id,
    status: vector.status,
    reason: vector.reason,
    output: vector.output,
  };
}

function recoveryArtifact(report: RecoveryReport): JsonObject {
  return {
    artifactKind: "independent-recovery-agreement",
    format: "sytui-independent-v0",
    preparationOnly: true,
    fixtureIdentity: report.fixtureIdentity,
    scenarios: report.scenarios.map(recoveryJson),
    counts: {
      scenarios: report.scenarios.length,
      agreed: report.scenarios.filter((scenario) => scenario.status === "agreed").length,
      refused: report.scenarios.filter((scenario) => scenario.status === "refused").length,
    },
  };
}

function recoveryJson(result: RecoveryResult): JsonObject {
  return {
    id: result.id,
    status: result.status,
    expectedOutcome: result.expectedOutcome,
    actualOutcome: result.actualOutcome,
    state: result.state,
    parity: result.parity,
    reason: result.reason,
  };
}

function reportMarkdown(corpus: CorpusReport, recovery: RecoveryReport): string {
  const lines = [
    "# Independent oracle report",
    "",
    "> Preparation-only P5-02 lane. This is not an acceptance or release claim.",
    "",
    "## Corpus",
    "",
    `- vector fixture identity: \`${corpus.fixtureIdentity}\``,
    `- recovery fixture identity: \`${recovery.fixtureIdentity}\``,
    "- hashing policy: one SHA-256 identity per fixture corpus; no per-output authority hash",
    "",
    "| family              | vectors | agreed | mismatches |",
    "| ------------------- | ------: | -----: | ---------: |",
    tableRow("semantic snapshots", corpus.semantic),
    tableRow("rational layout", corpus.layout),
    tableRow("CellFrame", corpus.frames),
    tableRow("TerminalTransaction", corpus.transactions),
    tableRow("recovery traces", recovery.scenarios),
  ];
  lines.push(
    "",
    "## Checks",
    "",
    "- semantic: closed IDs, roots, references, action routes, and monotonic revisions",
    "- layout: BigInt rational allocation and cumulative half-even quantization",
    "- CellFrame: dimensions, row-major occupancy, span ownership, links, styles, cursor, and profile IDs",
    "- transactions: base64, monotonic write boundaries, accepted offset, writer/recovery state",
    "- recovery: ordered virtual events, resize invalidation, desynchronization, close outcomes, and paired command path",
    "",
    "## Limitations",
    "",
    "- Fixtures are intentionally small and local; they are not the complete conformance corpus.",
    "- The solver does not import or execute SyTUI TypeScript algorithms, so these records are not yet cross-implementation agreement evidence.",
    "- A later run must bind the accepted public corpus and human decision-owner review before P5-02 can be considered complete.",
    "",
  );
  return lines.join("\n");
}

function tableRow(name: string, values: readonly { readonly status: string }[]): string {
  const agreedCount = values.filter((value) => value.status === "agreed").length;
  const mismatchCount = values.length - agreedCount;
  return `| ${name.padEnd(19)} | ${String(values.length).padStart(7)} | ${String(agreedCount).padStart(6)} | ${String(mismatchCount).padStart(10)} |`;
}

function provenanceMarkdown(corpus: CorpusReport, recovery: RecoveryReport): string {
  return [
    "# Algorithm provenance",
    "",
    "> Preparation-only record; not a P5 acceptance claim.",
    "",
    "## Boundary",
    "",
    "The solver is authored in this directory and uses only Node standard-library file, crypto, and byte APIs. It consumes public JSON contract shapes and does not import SyPi, `@sytui/spec`, `@sytui/core`, `@sytui/host-node`, `@sytui/testing`, or any adapter package.",
    "",
    "## Independent algorithms",
    "",
    "- scene admission walks IDs and references directly and applies its own revision/refusal checks",
    "- layout uses a local BigInt rational type and cumulative half-even quantizer",
    "- CellFrame checks occupancy and ownership from the declared cells and spans",
    "- transaction checks decode bytes and validates writer boundary/recovery invariants",
    "- recovery replays ordered public scenario events with an explicit local state machine",
    "",
    "## Current preparation identities",
    "",
    `- vector corpus: \`${corpus.fixtureIdentity}\``,
    `- recovery corpus: \`${recovery.fixtureIdentity}\``,
    "- digest scope: fixture identity only; output records remain inspectable JSON",
    "",
    "## Required next proof",
    "",
    "Cross-run agreement must be performed against the accepted immutable corpus, with import/provenance audit and human decision-owner review. This preparation record deliberately does not manufacture that proof.",
    "",
  ].join("\n");
}

function total(corpus: CorpusReport): number {
  return (
    corpus.semantic.length +
    corpus.layout.length +
    corpus.frames.length +
    corpus.transactions.length
  );
}

function agreed(corpus: CorpusReport): number {
  return [...corpus.semantic, ...corpus.layout, ...corpus.frames, ...corpus.transactions].filter(
    (vector) => vector.status === "agreed",
  ).length;
}

function mismatches(corpus: CorpusReport): number {
  return [...corpus.semantic, ...corpus.layout, ...corpus.frames, ...corpus.transactions].filter(
    (vector) => vector.status === "mismatch",
  ).length;
}

await main().catch((cause: unknown) => {
  writeText(
    nodeProcess.stderr,
    `sytui independent oracle failed: ${cause instanceof Error ? cause.message : String(cause)}\n`,
  );
  nodeProcess.exitCode = 1;
});

interface OracleOutputStream {
  write(bytes: Uint8Array): boolean;
}

function writeText(stream: OracleOutputStream, value: string): void {
  stream.write(new TextEncoder().encode(value));
}
