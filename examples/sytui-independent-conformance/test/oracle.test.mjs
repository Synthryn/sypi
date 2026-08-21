import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import assert from "node:assert/strict";
import { describe, test } from "node:test";

const root = fileURLToPath(new URL("..", import.meta.url));
const artifacts = join(root, "artifacts");
const cli = join(root, "dist", "cli.js");

function runOracle() {
  return execFileSync(process.execPath, [cli], { cwd: root, encoding: "utf8" });
}

async function readArtifact(name) {
  return JSON.parse(await readFile(join(artifacts, name), "utf8"));
}

describe("independent conformance preparation oracle", () => {
  test("keeps the oracle solver independent from SyPi and SyTUI", async () => {
    const files = ["cli.ts", "json.ts", "solver.ts"];
    for (const file of files) {
      const source = await readFile(join(root, "src", file), "utf8");
      assert.doesNotMatch(
        source,
        /(?:from|import)\s+(?:type\s+)?["'][^"']*(?:packages\/sytui|@sytui\/|sypi)/iu,
        file,
      );
      assert.doesNotMatch(source, /\b(?:rust|cargo|golang|go build)\b/iu, file);
    }
  });

  test("keeps the shell demo on public SyTUI package imports", async () => {
    const files = ["demo.ts", "shell-renderer.ts", "shell.ts"];
    for (const file of files) {
      const source = await readFile(join(root, "src", file), "utf8");
      assert.doesNotMatch(source, /(?:from|import)\s+[^;]*["'][^"']*(?:packages\/|sypi)/iu, file);
      assert.doesNotMatch(source, /\b(?:rust|cargo|golang|go build)\b/iu, file);
    }
  });

  test("keeps type-aware linting on the standalone Node configuration", async () => {
    const config = JSON.parse(await readFile(join(root, "tsconfig.oxlint.json"), "utf8"));
    assert.equal(config.extends, "../../tsconfig.sytui.json");
    assert.deepEqual(config.compilerOptions?.typeRoots, ["../../node_modules/@types"]);
  });

  test("keeps the example lint lane on the strict SyTUI policy", async () => {
    const config = JSON.parse(await readFile(join(root, ".oxlintrc.json"), "utf8"));
    assert.deepEqual(config.extends, ["../../packages/sytui-oxlint.json"]);
    const sourceOverride = config.overrides.find((entry) => entry.files.includes("src/**/*.ts"));
    assert.equal(sourceOverride.rules["max-lines"][1].max, 800);
    const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    assert.match(manifest.scripts["sytui:lint"], /--config \.oxlintrc\.json/u);
  });

  test("regenerates deterministic vector and recovery records", async () => {
    const firstOutput = runOracle();
    assert.match(firstOutput, /12 vectors, 4 recovery scenarios prepared/u);
    const firstVectors = await readFile(join(artifacts, "vector-agreement.json"), "utf8");
    const firstRecovery = await readFile(join(artifacts, "recovery-agreement.json"), "utf8");
    runOracle();
    assert.equal(await readFile(join(artifacts, "vector-agreement.json"), "utf8"), firstVectors);
    assert.equal(await readFile(join(artifacts, "recovery-agreement.json"), "utf8"), firstRecovery);
  });

  test("records every public vector family as agreement without hiding refusals", async () => {
    const report = await readArtifact("vector-agreement.json");
    assert.equal(report.preparationOnly, true);
    assert.equal(report.counts.agreed, 12);
    assert.equal(report.counts.mismatches, 0);
    assert.equal(report.vectors.semantic[1].output.status, "refused");
    assert.equal(report.vectors.semantic[3].output.status, "refused");
    assert.equal(report.vectors.cellFrames[1].output.status, "refused");
    assert.equal(report.vectors.transactions[2].output.status, "refused");
  });

  test("records recovery state transitions and keyboard/pointer parity", async () => {
    const report = await readArtifact("recovery-agreement.json");
    assert.equal(report.preparationOnly, true);
    assert.equal(report.counts.agreed, 4);
    assert.equal(report.scenarios[0].parity, "paired-command");
    assert.equal(report.scenarios[0].state.recoveryState, "full-frame-required");
    assert.equal(report.scenarios[1].actualOutcome, "desynchronized");
    assert.equal(report.scenarios[2].actualOutcome, "closed");
    assert.equal(report.scenarios[3].actualOutcome, "failed");
  });
});
