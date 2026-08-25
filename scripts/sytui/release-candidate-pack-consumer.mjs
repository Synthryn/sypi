import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, digestText } from "./release-candidate-pack-support.mjs";
import { packageDigestMap } from "./release-candidate-pack-receipt.mjs";
import { consumerHarnessSource } from "./release-candidate-pack-consumer-harness.mjs";

export function writeConsumer(directory, packageNames, options = {}) {
  const dependencies = Object.fromEntries(packageNames.map((name) => [name, "0.0.0"]));
  const artifact = options.artifact;
  const tarballs = options.tarballs;
  if (artifact === undefined || !(tarballs instanceof Map)) {
    throw new Error("release candidate consumer requires artifact tarballs");
  }
  const digestDirectory = join(directory, "candidate-tarballs");
  mkdirSync(digestDirectory, { recursive: true });
  for (const record of artifact.packages) {
    const tarball = tarballs.get(record.name);
    if (tarball === undefined) throw new Error(`missing consumer tarball for ${record.name}`);
    copyFileSync(tarball.path, join(digestDirectory, record.tarball.filename));
  }
  writeFileSync(
    join(directory, "package.json"),
    `${JSON.stringify({ name: "sytui-release-consumer", private: true, type: "module", dependencies }, null, 2)}\n`,
  );
  writeFileSync(join(directory, "verify.mjs"), consumerSource(artifact));
}

function consumerSource(artifact) {
  const expectedArtifact = JSON.stringify({
    artifactDigest: digestText(canonicalJson(artifact)),
    packageDigests: packageDigestMap(artifact),
    packageNames: artifact.packageNames,
    spec: artifact.spec,
  });
  return `import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as facade from "sytui";
import * as ui from "sytui/ui";
import * as controllers from "@sytui/controllers";
import * as extensionHost from "@sytui/extension-host";
import * as extensionSdk from "@sytui/extension-sdk";
import { SYTUI_CORE_REVISION } from "@sytui/spec";
import * as testing from "@sytui/testing";

const expected = ${expectedArtifact};
${consumerHarnessSource(artifact)}
const report = await testing.runIntegratedSoak({
  nowMicros: () => Number(process.hrtime.bigint() / 1_000n),
  provenance: {
    apiSurface: "packed-public-api",
    artifactHash: expected.artifactDigest,
    independentAttestation: "required-external",
    limitations: ["packed consumer evidence is local and unsigned"],
    packageHash: digest(Buffer.from(JSON.stringify(expected.packageDigests))),
    route: { routeHash: digest(Buffer.from("sytui-packed-consumer-route:v1")), routeId: "packed-consumer" },
    runtime: "Node " + process.versions.node,
    sourcePaths: ["candidate-tarballs", "packed-public-api"],
  },
  runner: { run: (workloadId) => workloads[workloadId]() },
});
assert.equal(report.status, "passed", "packed integrated soak did not pass");
assert.deepEqual(report.missingCoverage, [], "packed integrated soak coverage is incomplete");
const input = new Input();
const output = new Output();
const source = facade.createAppSource({ initialState: "ready", render: (state) => ui.Panel({ label: "release consumer", children: [ui.Text({ text: state })] }) });
const app = facade.createApp({ advanced: { environment: { inputIsTTY: true, outputIsTTY: true, platform: "linux", rawModeAvailable: true, term: "xterm-256color" }, input, output, rawMode: true }, source });
const started = await app.start();
assert.equal(started.state, "active");
assert.ok(output.writes.length > 0);
const closed = await app.close();
assert.equal(closed.outcome, "closed");
assert.equal(app.snapshot.state, "closed");
process.stdout.write("sytui-release-consumer: " + JSON.stringify({
  artifactDigest: expected.artifactDigest,
  packageDigests: expected.packageDigests,
  packageCount: expected.packageNames.length,
  spec: expected.spec,
  status: "passed",
  takeover: {
    interactionCoverage: takeoverInteractionCoverage,
    lifecycle: "passed",
    semantic: takeoverSemanticEvidence,
    semanticCoverage: takeoverSemanticCoverage,
    adapterCoverage: takeoverAdapterCoverage,
    adapters: takeoverAdapterEvidence,
    writes: output.writes.length,
  },
  integratedSoak: {
    coverage: report.measurements.flatMap((measurement) => measurement.coverage).filter((value, index, values) => values.indexOf(value) === index).toSorted(),
    reportHash: testing.integratedSoakReportHash(report),
    status: report.status,
    trusted: report.trusted,
    workloads: report.measurements.map(({ workloadId }) => workloadId),
  },
}) + "\\n");
`;
}
