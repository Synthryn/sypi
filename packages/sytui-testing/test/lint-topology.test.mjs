import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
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

void test("testing benchmarks declare every adapter package they import", () => {
  const manifest = readRecord(`${ROOT}packages/sytui-testing/package.json`);
  assert.deepEqual(
    TESTING_SIBLING_EDGES.map((dependency) => manifest.devDependencies?.[dependency]),
    ["0.0.0", "0.0.0"],
  );
});

void test("dedicated benchmark modules use focused source complexity caps", () => {
  const config = readRecord(`${ROOT}packages/sytui-testing/.oxlintrc.json`);
  assert.equal(config.overrides?.length, 1, "dedicated benchmark source override count");
  const override = config.overrides?.[0];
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
    assert.equal(JSON.stringify(config).includes('"off"'), false, `${directory} has no disables`);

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
