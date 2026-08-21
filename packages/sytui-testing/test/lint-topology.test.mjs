import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OXLINT = fileURLToPath(new URL("../../../node_modules/.bin/oxlint", import.meta.url));
const TESTING_SIBLING_EDGES = ["@sytui/controllers", "@sytui/jsx"];
const PACKAGE_DIRECTORIES = [
  "sytui-controllers",
  "sytui-core",
  "sytui-extension-host",
  "sytui-extension-sdk",
  "sytui-host-node",
  "sytui-jsx",
  "sytui-primitives",
  "sytui-react",
  "sytui-solid",
  "sytui-spec",
  "sytui-testing",
  "sytui-ui",
  "sytui-vue",
];

void test("all SyTUI package lint commands load their strict nested config", () => {
  assert.doesNotThrow(verifyTopology);
});

void test("authored package sources reject god files while exempting only generated Unicode data", () => {
  assert.doesNotThrow(verifyGodFileTopology);
});

function verifyGodFileTopology() {
  const shared = readRecord(`${ROOT}packages/sytui-oxlint.json`);
  const sourceOverride = shared.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("src/**/*.ts"),
  );
  assert.deepEqual(sourceOverride?.files, ["src/**/*.ts", "src/**/*.tsx"]);
  assert.deepEqual(sourceOverride?.rules?.["max-lines"], [
    "error",
    { max: 2000, skipBlankLines: true, skipComments: true },
  ]);

  const core = readRecord(`${ROOT}packages/sytui-core/.oxlintrc.json`);
  assert.deepEqual(core.overrides, [
    { files: ["src/unicode-data.ts"], rules: { "max-lines": "off" } },
  ]);

  const packageRoot = `${ROOT}packages/sytui-core`;
  const sourceConfig = readOutputRecord(
    execFileSync(OXLINT, ["--print-config", "src/index.ts"], {
      cwd: packageRoot,
      encoding: "utf8",
    }),
  );
  const printedSourceOverride = sourceConfig.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("src/**/*.ts"),
  );
  assert.equal(printedSourceOverride?.rules?.["max-lines"]?.[0], "deny");

  const generatedConfig = readOutputRecord(
    execFileSync(OXLINT, ["--print-config", "src/unicode-data.ts"], {
      cwd: packageRoot,
      encoding: "utf8",
    }),
  );
  const printedGeneratedOverride = generatedConfig.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("src/unicode-data.ts"),
  );
  assert.equal(printedGeneratedOverride?.rules?.["max-lines"], "allow");

  const temporaryDirectory = mkdtempSync(join(packageRoot, "src", "lint-topology-"));
  const syntheticPath = join(temporaryDirectory, "too-large.ts");
  try {
    writeFileSync(
      syntheticPath,
      Array.from({ length: 2001 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    let failure;
    try {
      execFileSync(OXLINT, ["--type-aware", "--deny-warnings", syntheticPath], {
        cwd: packageRoot,
        encoding: "utf8",
      });
    } catch (error) {
      failure = error;
    }
    assert.ok(failure);
    assert.match(`${failure.stdout ?? ""}${failure.stderr ?? ""}`, /max-lines/);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

void test("testing benchmarks declare every adapter package they import", () => {
  const manifest = readRecord(`${ROOT}packages/sytui-testing/package.json`);
  assert.deepEqual(
    TESTING_SIBLING_EDGES.map((dependency) => manifest.devDependencies?.[dependency]),
    ["0.0.0", "0.0.0"],
  );
});

void test("dedicated benchmark modules use focused source complexity caps", () => {
  const config = readRecord(`${ROOT}packages/sytui-testing/.oxlintrc.json`);
  assert.equal(config.overrides?.length, 2, "testing source override count");
  const override = config.overrides?.find((candidate) =>
    candidate.files?.includes("src/dedicated-benchmarks-*.ts"),
  );
  assert.deepEqual(override?.files, ["src/dedicated-benchmarks-*.ts"]);
  assert.deepEqual(override.rules?.["max-lines"], [
    "error",
    { max: 700, skipBlankLines: true, skipComments: true },
  ]);
  assert.deepEqual(override.rules?.["max-lines-per-function"], [
    "error",
    { max: 120, skipBlankLines: true, skipComments: true },
  ]);
  assert.deepEqual(override.rules?.complexity, ["error", { max: 20 }]);
  const diagnosticsOverride = config.overrides?.find((candidate) =>
    candidate.files?.includes("src/diagnostics*.ts"),
  );
  assert.deepEqual(diagnosticsOverride?.rules?.["max-lines"], [
    "error",
    { max: 700, skipBlankLines: true, skipComments: true },
  ]);
});

function verifyTopology() {
  for (const directory of PACKAGE_DIRECTORIES) {
    const packageRoot = `${ROOT}packages/${directory}`;
    const manifest = readRecord(`${packageRoot}/package.json`);
    const hasScripts = existsSync(`${packageRoot}/scripts`);
    const expectedTarget = hasScripts ? "src test scripts" : "src test";
    assert.equal(
      manifest.scripts?.lint,
      `oxlint --type-aware --deny-warnings ${expectedTarget}`,
      `${directory} lint command`,
    );

    const config = readRecord(`${packageRoot}/.oxlintrc.json`);
    assert.ok(config.extends?.includes("../sytui-oxlint.json"), `${directory} strict inheritance`);
    assert.equal("ignores" in config, false, `${directory} ignores no files`);
    assert.equal("ignorePatterns" in config, false, `${directory} ignores no patterns`);
    if (directory === "sytui-core") {
      assert.deepEqual(config.overrides, [
        { files: ["src/unicode-data.ts"], rules: { "max-lines": "off" } },
      ]);
    } else {
      assert.equal(JSON.stringify(config).includes('"off"'), false, `${directory} has no disables`);
    }

    const debugFiles = execFileSync(
      OXLINT,
      ["--debug", "files", "--type-aware", "--deny-warnings", ...expectedTarget.split(" ")],
      { cwd: packageRoot, encoding: "utf8" },
    );
    assert.match(debugFiles, /^src\//mu, `${directory} source tree`);
    if (existsSync(`${packageRoot}/test`))
      assert.match(debugFiles, /^test\//mu, `${directory} test tree`);
    if (hasScripts) assert.match(debugFiles, /^scripts\//mu, `${directory} scripts tree`);

    const printed = readOutputRecord(
      execFileSync(OXLINT, ["--print-config", "src/index.ts"], {
        cwd: packageRoot,
        encoding: "utf8",
      }),
    );
    assert.equal(
      printed.rules?.["promise/no-multiple-resolved"],
      "deny",
      `${directory} nested strict rules`,
    );
  }
}

function readRecord(path) {
  const value = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(typeof value, "object", `${path} object`);
  assert.notEqual(value, null, `${path} non-null`);
  assert.equal(Array.isArray(value), false, `${path} record`);
  return value;
}

function readOutputRecord(output) {
  const value = JSON.parse(output);
  assert.equal(typeof value, "object", "Oxlint config output object");
  assert.notEqual(value, null, "Oxlint config output non-null");
  assert.equal(Array.isArray(value), false, "Oxlint config output record");
  return value;
}
