import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { inspectBoundarySyntax } from "../../../scripts/sytui/check-boundary-syntax.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const OXLINT = fileURLToPath(new URL("../../../node_modules/.bin/oxlint", import.meta.url));
const TESTING_SIBLING_EDGES = ["@sytui/controllers", "@sytui/jsx"];
const STRICT_SOURCE_RULES = Object.freeze({
  "max-lines-per-function": ["error", { max: 120, skipBlankLines: true, skipComments: true }],
  complexity: ["error", { max: 30 }],
});
const AUTHORED_TEST_FILES = [
  "**/test/**/*.ts",
  "**/test/**/*.tsx",
  "**/test/**/*.mjs",
  "**/test/**/*.mts",
  "**/test/**/*.js",
  "**/test/**/*.jsx",
];
const AUTHORED_TEST_RULES = Object.freeze({
  max: 2300,
  skipBlankLines: true,
  skipComments: true,
});
const AUTHORED_SCRIPT_FILES = ["**/scripts/**/*.mjs", "**/scripts/**/*.ts"];
const AUTHORED_SCRIPT_RULES = Object.freeze({
  max: 1200,
  skipBlankLines: true,
  skipComments: true,
});
const LEGACY_SOURCE_BASELINE = Object.freeze({
  "src/selection.ts": { complexity: 33 },
  "src/interaction-commands.ts": { maxLinesPerFunction: 130 },
  "src/layout-solver.ts": { maxLinesPerFunction: 130, complexity: 46 },
  "src/interaction-focus.ts": { complexity: 31 },
  "src/line-break-rules.ts": { complexity: 66 },
  "src/unicode-grapheme.ts": { complexity: 41 },
  "src/supervised-component.ts": { maxLinesPerFunction: 175 },
  "src/policy.ts": { complexity: 35 },
  "src/declarative-parse.ts": { complexity: 36 },
  "src/interaction-artifacts.ts": { maxLinesPerFunction: 179, complexity: 32 },
  "src/writer.ts": { complexity: 31 },
  "src/app.ts": { maxLinesPerFunction: 155, complexity: 31 },
  "src/manifest.ts": { maxLinesPerFunction: 123 },
  "src/validation-accessibility.ts": { complexity: 42 },
  "src/validation-terminal.ts": { complexity: 33 },
  "src/validation-schema.ts": { maxLinesPerFunction: 188, complexity: 55 },
  "src/validation-scene.ts": { maxLinesPerFunction: 126, complexity: 65 },
  "src/compatibility.ts": { maxLinesPerFunction: 154 },
  "src/guards.ts": { complexity: 31 },
  "src/scenario.ts": { maxLinesPerFunction: 189, complexity: 34 },
  "src/diagnostics-inspector.ts": { maxLinesPerFunction: 141, complexity: 32 },
  "src/authoring-conformance.ts": { maxLinesPerFunction: 232, complexity: 32 },
});
const PACKAGE_DIRECTORIES = [
  "sytui",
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
const EXAMPLE_DIRECTORIES = [
  "sytui-agent-console",
  "sytui-independent-conformance",
  "sytui-pty-smoke",
  "sytui-second-consumer",
  "sytui-third-party",
];
const INDEPENDENT_EXAMPLE_ROOT = `${ROOT}examples/sytui-independent-conformance`;

void test("all SyTUI package lint commands load their strict nested config", () => {
  assert.doesNotThrow(verifyTopology);
});

void test("the independent conformance lint lane loads the strict nested config", () => {
  const manifest = readRecord(`${INDEPENDENT_EXAMPLE_ROOT}/package.json`);
  assert.equal(manifest.peerDependencies?.sytui, "0.0.0");
  assert.match(
    manifest.scripts?.["sytui:lint"],
    /^oxlint --config \.oxlintrc\.json --type-aware --tsconfig tsconfig\.oxlint\.json --deny-warnings --report-unused-disable-directives src test$/u,
  );

  const config = readRecord(`${INDEPENDENT_EXAMPLE_ROOT}/.oxlintrc.json`);
  assert.deepEqual(config.extends, ["../../packages/sytui-oxlint.json"]);
  assert.equal("ignores" in config, false, "example ignores no files");
  assert.equal("ignorePatterns" in config, false, "example ignores no patterns");
  assert.equal(config.overrides, undefined, "example adds no weaker local override");

  const printed = readOutputRecord(
    execFileSync(OXLINT, ["--config", ".oxlintrc.json", "--print-config", "src/shell.ts"], {
      cwd: INDEPENDENT_EXAMPLE_ROOT,
      encoding: "utf8",
    }),
  );
  assert.equal(
    printed.rules?.["promise/no-multiple-resolved"],
    "deny",
    "example strict promise rules",
  );
  const typeScriptOverride = printed.overrides?.find((override) =>
    override.files?.includes("**/*.ts"),
  );
  assert.equal(
    typeScriptOverride?.rules?.["typescript/no-unsafe-assignment"],
    "deny",
    "example strict TypeScript rules",
  );
  const sourceOverride = printed.overrides?.find((override) =>
    override.files?.includes("**/src/**/*.ts"),
  );
  assert.deepEqual(sourceOverride?.rules?.["max-lines"], [
    "deny",
    [{ max: 800, skipBlankLines: true, skipComments: true }],
  ]);
  assert.deepEqual(sourceOverride?.rules?.["max-lines-per-function"], [
    "deny",
    [{ max: 120, skipBlankLines: true, skipComments: true }],
  ]);
  assert.deepEqual(sourceOverride?.rules?.complexity, ["deny", [{ max: 30 }]]);
});

void test("authored SyTUI files reject god files while exempting only generated data", () => {
  assert.doesNotThrow(verifyGodFileTopology);
});

void test("every SyTUI example lint lane inherits the bounded source policy", () => {
  assert.doesNotThrow(verifyExampleLintTopology);
});

void test("syntax boundary finds explicit any forms without matching prose", () => {
  const source = [
    "type Alias = any;",
    "const regex = /any/u;",
    "type Union =",
    "  any | string;",
    "type Tuple = [any];",
    "const map = new Map",
    "  ();",
    "const set = new Set /* comment */",
    "  ();",
    "const typed = new Map<string, number>();",
    "const globalMap = new globalThis.Map();",
    "const parenthesizedSet = new (Set)();",
    "const property = object.any;",
    "const objectLiteral = { any: 1 };",
    "const jsx = <Text>any</Text>;",
    'const prose = "any"; // any',
  ].join("\n");
  const syntax = inspectBoundarySyntax(source);
  assert.deepEqual([...syntax.anyLines], [1, 4, 5]);
  assert.deepEqual([...syntax.untypedCollectionLines], [6, 8, 11, 12]);
  assert.deepEqual(
    [...inspectBoundarySyntax("const value = <any>input;", "fixture.ts").anyLines],
    [1],
  );
});

function verifyGodFileTopology() {
  const shared = readRecord(`${ROOT}packages/sytui-oxlint.json`);
  const authoredTestOverride = shared.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("**/test/**/*.ts"),
  );
  assert.deepEqual(authoredTestOverride?.files, AUTHORED_TEST_FILES);
  assert.deepEqual(authoredTestOverride?.rules?.["max-lines"], ["error", AUTHORED_TEST_RULES]);

  const authoredScriptOverride = shared.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("**/scripts/**/*.mjs"),
  );
  assert.deepEqual(authoredScriptOverride?.files, AUTHORED_SCRIPT_FILES);
  assert.deepEqual(authoredScriptOverride?.rules?.["max-lines"], ["error", AUTHORED_SCRIPT_RULES]);
  assert.deepEqual(authoredScriptOverride?.rules?.["max-lines-per-function"], [
    "error",
    { max: 220, skipBlankLines: true, skipComments: true },
  ]);
  assert.deepEqual(authoredScriptOverride?.rules?.complexity, ["error", { max: 110 }]);

  const sourceOverride = shared.overrides?.find(
    (override) => Array.isArray(override.files) && override.files.includes("**/src/**/*.ts"),
  );
  assert.deepEqual(sourceOverride?.files, ["**/src/**/*.ts", "**/src/**/*.tsx"]);
  assert.deepEqual(sourceOverride?.rules?.["max-lines"], [
    "error",
    { max: 800, skipBlankLines: true, skipComments: true },
  ]);
  assert.deepEqual(
    sourceOverride?.rules?.["max-lines-per-function"],
    STRICT_SOURCE_RULES["max-lines-per-function"],
  );
  assert.deepEqual(sourceOverride?.rules?.complexity, STRICT_SOURCE_RULES.complexity);

  const baselineOverrides = shared.overrides.filter(
    (override) =>
      Array.isArray(override.files) &&
      override.files.length === 1 &&
      typeof override.files[0] === "string" &&
      override.files[0].startsWith("src/"),
  );
  assert.equal(
    baselineOverrides.length,
    Object.keys(LEGACY_SOURCE_BASELINE).length,
    "each legacy source exception must be explicit",
  );
  for (const [file, baseline] of Object.entries(LEGACY_SOURCE_BASELINE)) {
    const override = baselineOverrides.find((candidate) => candidate.files[0] === file);
    assert.ok(override, `${file} legacy source baseline`);
    assert.equal(
      override.rules?.["max-lines-per-function"]?.[0],
      baseline.maxLinesPerFunction === undefined ? undefined : "error",
      `${file} max-lines-per-function remains enforced`,
    );
    if (baseline.maxLinesPerFunction !== undefined)
      assert.deepEqual(
        override.rules["max-lines-per-function"],
        [
          "error",
          {
            max: baseline.maxLinesPerFunction,
            skipBlankLines: true,
            skipComments: true,
          },
        ],
        `${file} max-lines-per-function baseline`,
      );
    assert.equal(
      override.rules?.complexity?.[0],
      baseline.complexity === undefined ? undefined : "error",
      `${file} complexity remains enforced`,
    );
    if (baseline.complexity !== undefined)
      assert.deepEqual(
        override.rules.complexity,
        ["error", { max: baseline.complexity }],
        `${file} complexity baseline`,
      );
  }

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
    (override) => Array.isArray(override.files) && override.files.includes("**/src/**/*.ts"),
  );
  assert.equal(printedSourceOverride?.rules?.["max-lines"]?.[0], "deny");
  assert.equal(printedSourceOverride?.rules?.["max-lines-per-function"]?.[0], "deny");
  assert.equal(printedSourceOverride?.rules?.complexity?.[0], "deny");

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
  const syntheticFunctionPath = join(temporaryDirectory, "too-long-function.ts");
  const syntheticComplexityPath = join(temporaryDirectory, "too-complex.ts");
  try {
    writeFileSync(
      syntheticPath,
      Array.from({ length: 801 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    writeFileSync(
      syntheticFunctionPath,
      [
        "export function tooLong() {",
        "  return [",
        ...Array.from({ length: 121 }, () => '    "value",'),
        "  ].length;",
        "}",
        "",
      ].join("\n"),
    );
    writeFileSync(
      syntheticComplexityPath,
      [
        "export function tooComplex(value: number): number {",
        ...Array.from({ length: 31 }, (_, index) => `  if (value === ${index}) return value;`),
        "  return -1;",
        "}",
        "",
      ].join("\n"),
    );
    const fileFailure = lintFailure(syntheticPath, packageRoot);
    const functionFailure = lintFailure(syntheticFunctionPath, packageRoot);
    const complexityFailure = lintFailure(syntheticComplexityPath, packageRoot);
    assert.match(fileFailure, /max-lines/u);
    assert.match(functionFailure, /max-lines-per-function/u);
    assert.match(complexityFailure, /complexity/u);
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }

  const packageTestRoot = `${ROOT}packages/sytui-testing`;
  const packageTestTemporaryDirectory = mkdtempSync(
    join(packageTestRoot, "test", "lint-topology-"),
  );
  const packageTestSyntheticPath = join(packageTestTemporaryDirectory, "too-large.ts");
  try {
    writeFileSync(
      packageTestSyntheticPath,
      Array.from({ length: 2301 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    const packageTestFailure = lintFailure(packageTestSyntheticPath, packageTestRoot);
    assert.match(packageTestFailure, /max-lines/u);
  } finally {
    rmSync(packageTestTemporaryDirectory, { recursive: true, force: true });
  }

  const packageScriptRoot = `${ROOT}packages/sytui-testing`;
  const packageScriptTemporaryDirectory = mkdtempSync(
    join(packageScriptRoot, "scripts", "lint-topology-"),
  );
  const packageScriptSyntheticPath = join(packageScriptTemporaryDirectory, "too-large.mjs");
  try {
    writeFileSync(
      packageScriptSyntheticPath,
      Array.from({ length: 1201 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    const packageScriptFailure = lintFailure(packageScriptSyntheticPath, packageScriptRoot);
    assert.match(packageScriptFailure, /max-lines/u);
  } finally {
    rmSync(packageScriptTemporaryDirectory, { recursive: true, force: true });
  }

  const exampleRoot = `${ROOT}examples/sytui-second-consumer`;
  const exampleTemporaryDirectory = mkdtempSync(join(exampleRoot, "src", "lint-topology-"));
  const exampleSyntheticPath = join(exampleTemporaryDirectory, "too-large.ts");
  try {
    writeFileSync(
      exampleSyntheticPath,
      Array.from({ length: 801 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    const exampleFailure = lintFailure(exampleSyntheticPath, exampleRoot, [
      "--config",
      "../../packages/sytui-oxlint.json",
      "--tsconfig",
      "../../tsconfig.sytui.json",
    ]);
    assert.match(exampleFailure, /max-lines/u);
  } finally {
    rmSync(exampleTemporaryDirectory, { recursive: true, force: true });
  }

  const exampleTestTemporaryDirectory = mkdtempSync(join(exampleRoot, "test", "lint-topology-"));
  const exampleTestSyntheticPath = join(exampleTestTemporaryDirectory, "too-large.mjs");
  try {
    writeFileSync(
      exampleTestSyntheticPath,
      Array.from({ length: 2301 }, (_, index) => `export const line${index} = ${index};`).join(
        "\n",
      ) + "\n",
    );
    const exampleTestFailure = lintFailure(exampleTestSyntheticPath, exampleRoot, [
      "--config",
      "../../packages/sytui-oxlint.json",
      "--tsconfig",
      "../../tsconfig.sytui.json",
    ]);
    assert.match(exampleTestFailure, /max-lines/u);
  } finally {
    rmSync(exampleTestTemporaryDirectory, { recursive: true, force: true });
  }
}

function verifyExampleLintTopology() {
  for (const directory of EXAMPLE_DIRECTORIES) {
    const exampleRoot = `${ROOT}examples/${directory}`;
    const manifest = readRecord(`${exampleRoot}/package.json`);
    const lint = manifest.scripts?.["sytui:lint"];
    assert.equal(typeof lint, "string", `${directory} lint command`);
    assert.match(lint, /--type-aware/u, `${directory} type-aware lint`);
    assert.match(lint, /--deny-warnings/u, `${directory} warning gate`);
    assert.match(lint, /(?:^|\s)src test$/u, `${directory} source/test targets`);
    if (directory === "sytui-independent-conformance") {
      const config = readRecord(`${exampleRoot}/.oxlintrc.json`);
      assert.deepEqual(config.extends, ["../../packages/sytui-oxlint.json"]);
      assert.match(lint, /--config \.oxlintrc\.json/u, `${directory} strict config`);
    } else {
      assert.match(
        lint,
        /--config \.\.\/\.\.\/packages\/sytui-oxlint\.json/u,
        `${directory} strict config`,
      );
    }
  }
}

function lintFailure(path, cwd, options = []) {
  try {
    execFileSync(OXLINT, [...options, "--type-aware", "--deny-warnings", path], {
      cwd,
      encoding: "utf8",
    });
  } catch (error) {
    return `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  return "";
}

void test("testing benchmarks declare every adapter package they import", () => {
  const manifest = readRecord(`${ROOT}packages/sytui-testing/package.json`);
  assert.deepEqual(
    TESTING_SIBLING_EDGES.map((dependency) => manifest.dependencies?.[dependency]),
    ["0.0.0", "0.0.0"],
  );
});

void test("dedicated benchmark modules use focused source complexity caps", () => {
  const config = readRecord(`${ROOT}packages/sytui-testing/.oxlintrc.json`);
  assert.equal(config.overrides?.length, 4, "testing source override count");
  const componentRendererOverride = config.overrides?.find((candidate) =>
    candidate.files?.includes("src/component-renderer*.ts"),
  );
  assert.deepEqual(componentRendererOverride?.files, ["src/component-renderer*.ts"]);
  assert.deepEqual(componentRendererOverride.rules?.["max-lines"], [
    "error",
    { max: 600, skipBlankLines: true, skipComments: true },
  ]);
  const componentTestOverride = config.overrides?.find((candidate) =>
    candidate.files?.includes("test/component-renderer.test.ts"),
  );
  assert.deepEqual(componentTestOverride?.files, ["test/component-renderer.test.ts"]);
  assert.deepEqual(componentTestOverride.rules?.["max-lines"], [
    "error",
    { max: 500, skipBlankLines: true, skipComments: true },
  ]);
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
    const expectedName =
      directory === "sytui" ? "sytui" : `@sytui/${directory.slice("sytui-".length)}`;
    assert.equal(manifest.name, expectedName, `${directory} package name`);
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
