import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseJsonStrict } from "../src/json.ts";
import { directStages, reachableStages } from "../../../tooling/gate-stages.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TEST_TMP_ROOT = existsSync("/private/tmp") ? "/private/tmp" : tmpdir();
type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readObject(path: string): JsonObject {
  const parsed = parseJsonStrict(readFileSync(join(ROOT, path), "utf8"));
  if (!parsed.ok) throw new Error(`strict JSON parse failed: ${parsed.error.code}`);
  if (!isJsonObject(parsed.value)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  return parsed.value;
}

function readScripts(path: string): Record<string, string> {
  const scriptsValue = readObject(path)["scripts"];
  if (scriptsValue === undefined) return {};
  if (typeof scriptsValue !== "object" || scriptsValue === null || Array.isArray(scriptsValue)) {
    throw new Error(`${path} scripts must be a JSON object`);
  }
  const scripts: Record<string, string> = {};
  for (const [name, script] of Object.entries(scriptsValue)) {
    if (typeof script !== "string") throw new Error(`${path} script ${name} must be a string`);
    scripts[name] = script;
  }
  return scripts;
}

function scriptValue(name: string): string {
  return rootScripts[name] ?? "";
}

function packageScriptKeys(packageText: string, start: number, end: number): readonly string[] {
  return [...packageText.slice(start, end).matchAll(/^    "([^"]+)":/gmu)]
    .map((match) => match[1])
    .filter((key): key is string => key !== undefined);
}

function isSytuiScriptName(key: string): boolean {
  return key.startsWith("sytui:") || key.includes(":sytui");
}

function packageTarget(directory: string): string {
  return existsSync(join(ROOT, "packages", directory, "scripts")) ? "src test scripts" : "src test";
}

const ACTIVE_NON_PACKAGE_LINT_LANES = [
  ["scripts", ["scripts/sytui"]],
  [
    "script tests",
    readdirSync(join(ROOT, "scripts/sytui"))
      .filter((file) => file.endsWith(".test.mjs"))
      .map((file) => join("scripts/sytui", file)),
  ],
  ["benchmarks", ["benchmarks/sytui"]],
  [
    "examples",
    [
      "examples/sytui-third-party/src",
      "examples/sytui-third-party/test",
      "examples/sytui-second-consumer/src",
      "examples/sytui-second-consumer/test",
    ],
  ],
] as const;

const EXPECTED_SYTUI_SCRIPT_TEST_FILES = [
  "check-boundaries.test.mjs",
  "check-quality.test.mjs",
  "check-security.test.mjs",
  "fast-gate.test.mjs",
  "localization.test.mjs",
  "p4-02.test.mjs",
  "p4-04-artifacts.test.mjs",
  "p4-04-performance.test.mjs",
  "p4-05-artifacts.test.mjs",
  "p5-03-focused.test.mjs",
  "pack-smoke.test.mjs",
  "r1-06-integrated-soak.test.mjs",
  "r1-06-soak.test.mjs",
  "release-candidate-pack.test.mjs",
  "release-evidence-gate.test.mjs",
  "release-lab-executor.test.mjs",
  "security-fuzz-case.test.mjs",
  "ticket-runner.test.mjs",
] as const;
const SYTUI_SCRIPT_TEST_FAST_FILES = [
  "check-quality.test.mjs",
  "check-security.test.mjs",
  "fast-gate.test.mjs",
  "localization.test.mjs",
  "p4-04-artifacts.test.mjs",
  "p4-04-performance.test.mjs",
  "p4-05-artifacts.test.mjs",
  "p5-03-focused.test.mjs",
  "release-candidate-pack.test.mjs",
  "release-evidence-gate.test.mjs",
  "security-fuzz-case.test.mjs",
] as const;
// These suites spawn release-lab subprocesses or model external route and
// install prerequisites. They remain in the exhaustive gate and are omitted
// only from the bounded credentialless developer gate.
const SYTUI_LONG_EXTERNAL_RELEASE_LAB_TEST_FILES = [
  "p4-02.test.mjs",
  "release-lab-executor.test.mjs",
] as const;
const SYTUI_FAST_CONTRACT_TEST_NAME_PATTERN =
  "^(keeps scheduler signing in a later artifact admission phase|admits the exact persisted evaluator run in the second scheduler phase|verifies signed corpus and release scheduler envelopes|derives independent canonical digests for route admission bindings|rejects a caller-owned ledger and preserves a marker against delete/replay|rejects duplicate admission target IDs before building its lookup map|derives the route admission state root from the core override|keeps a malformed route marker available for a corrected admission)$";
const SYTUI_FAST_CONTRACT_TEST_FILES = SYTUI_LONG_EXTERNAL_RELEASE_LAB_TEST_FILES;
const SYTUI_SCRIPT_TEST_FILES = readdirSync(join(ROOT, "scripts/sytui"))
  .filter((file) => file.endsWith(".test.mjs"))
  .toSorted();
const SYTUI_FAST_SCRIPT_TEST_RUN_FILES = SYTUI_SCRIPT_TEST_FAST_FILES.filter(
  (file) => file !== "check-quality.test.mjs",
);
const SYTUI_FAST_SCRIPT_TEST_FILES = [...SYTUI_FAST_SCRIPT_TEST_RUN_FILES];
const SYTUI_SCRIPT_TEST_COMMAND = `node --test --test-concurrency=8 --test-timeout=120000 ${SYTUI_SCRIPT_TEST_FAST_FILES.map((file) => `scripts/sytui/${file}`).join(" ")} && node --test --test-concurrency=1 --test-timeout=120000 ${[...SYTUI_LONG_EXTERNAL_RELEASE_LAB_TEST_FILES, "ticket-runner.test.mjs"].map((file) => `scripts/sytui/${file}`).join(" ")}`;

const rootScripts = readScripts("package.json");
const SYPI_GATES = [
  "check",
  "test",
  "check:static",
  "check:tests",
  "test:packages",
  "typecheck:packages",
  "lint",
  "format",
  "format:check",
];
const SYTUI_SURFACES = [
  "packages/sytui-*",
  "scripts/sytui/**",
  "test/sytui-*",
  "benchmarks/sytui/**",
  "examples/sytui-third-party/**",
  "examples/sytui-second-consumer/**",
  "examples/sytui-independent-conformance/**",
  "spec/sytui/**",
  "tsconfig.sytui.json",
  ".github/workflows/sytui-*.yml",
] as const;
const SYTUI_LINT_LANES = [
  "sytui:lint:packages",
  "sytui:lint:scripts",
  "sytui:lint:scripts:tests",
  "sytui:lint:benchmarks",
  "sytui:lint:examples",
] as const;
const SYTUI_FORMAT_LANES = [
  "sytui:format:packages",
  "sytui:format:scripts",
  "sytui:format:benchmarks",
  "sytui:format:examples",
  "sytui:format:spec",
  "sytui:format:workflow",
  "sytui:format:config",
] as const;
const SYTUI_STANDALONE_STAGES = ["sytui:check:fast"];
const SYTUI_FAST_STAGES = [
  "sytui:typecheck",
  "sytui:package:build",
  "sytui:lint:fast",
  "sytui:format:check",
  "sytui:boundaries",
  "sytui:errors",
  "sytui:quality",
  "sytui:quality:test",
  "sytui:package:test",
  "sytui:example:runtime:check",
  "sytui:artifacts:check",
  "sytui:script:test:fast",
];
const SYTUI_PACKAGE_DIRECTORIES = [
  "sytui-controllers",
  "sytui-core",
  "sytui-extension-host",
  "sytui-extension-sdk",
  "sytui-host-node",
  "sytui-jsx",
  "sytui-primitives",
  "sytui-react",
  "sytui-spec",
  "sytui-solid",
  "sytui-testing",
  "sytui-ui",
  "sytui-vue",
] as const;
const SYTUI_TEST_PACKAGE_DIRECTORIES = SYTUI_PACKAGE_DIRECTORIES;
type ToolResult = Readonly<{ status: number; output: string }>;

function runTool(command: string, args: readonly string[]): ToolResult {
  try {
    const output = execFileSync(command, args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: 0, output };
  } catch (error: unknown) {
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
    ) {
      const stdout = "stdout" in error && typeof error.stdout === "string" ? error.stdout : "";
      const stderr = "stderr" in error && typeof error.stderr === "string" ? error.stderr : "";
      return { status: error.status, output: `${stdout}${stderr}` };
    }
    throw error;
  }
}

function stageReferences(command: string): readonly string[] {
  return [...command.matchAll(/\bnpm run (\S+)/gu)]
    .map((match) => match[1])
    .filter((stage): stage is string => stage !== undefined);
}

function countOccurrences(command: string, token: string): number {
  return command.split(token).length - 1;
}

describe("SyTUI script topology", () => {
  it("keeps SyTUI out of every SyPi gate command graph", () => {
    for (const gate of SYPI_GATES) {
      const stages = new Set([gate, ...reachableStages(rootScripts, gate)]);
      for (const stage of stages) {
        expect(rootScripts[stage], `${stage} is missing from package.json`).toBeTypeOf("string");
        expect(stage, `${stage} is a SyTUI stage`).not.toMatch(/^sytui(?::|$)/u);
        expect(stage, `${stage} names a SyTUI package`).not.toMatch(/packages\/sytui/iu);
      }
    }
  });

  it("keeps root compiler, linter, formatter, and test inputs SyTUI-free", () => {
    const packageConfigText = readFileSync(join(ROOT, "tsconfig.packages.json"), "utf8");
    expect(packageConfigText).toContain('"packages/sytui-*/**"');

    const lint = scriptValue("lint");
    for (const pattern of SYTUI_SURFACES) {
      expect(lint).toContain(`--ignore-pattern '${pattern}'`);
    }
    for (const pattern of SYTUI_SURFACES.map((surfacePattern) => `!${surfacePattern}`)) {
      expect(scriptValue("format")).toContain(pattern);
      expect(scriptValue("format:check")).toContain(pattern);
    }

    const sytuiLint = scriptValue("sytui:lint");
    for (const lane of SYTUI_LINT_LANES) expect(sytuiLint).toContain(`npm run ${lane}`);
    expect(sytuiLint).not.toContain("packages/sytui-*");
    const lintLaneTargets = {
      "sytui:lint:scripts": ["scripts/sytui"],
      "sytui:lint:scripts:tests": ["scripts/sytui/*.test.mjs"],
      "sytui:lint:benchmarks": ["benchmarks/sytui"],
      "sytui:lint:examples": [
        "examples/sytui-third-party",
        "examples/sytui-second-consumer",
        "examples/sytui-independent-conformance",
      ],
    } as const;
    for (const [lane, targets] of Object.entries(lintLaneTargets)) {
      for (const target of targets) {
        expect(rootScripts[lane], `${lane} does not name ${target}`).toContain(target);
      }
    }
    const sytuiFormat = scriptValue("sytui:format:check");
    for (const lane of SYTUI_FORMAT_LANES) expect(sytuiFormat).toContain(`npm run ${lane}:check`);
    expect(scriptValue("sytui:format")).not.toContain("packages/sytui-*");
    const formatLaneTargets = {
      "sytui:format:scripts": ["scripts/sytui"],
      "sytui:format:benchmarks": ["benchmarks/sytui"],
      "sytui:format:examples": [
        "examples/sytui-third-party",
        "examples/sytui-second-consumer",
        "examples/sytui-independent-conformance",
      ],
      "sytui:format:spec": ["spec/sytui"],
      "sytui:format:workflow": [".github/workflows/sytui-*.yml"],
      "sytui:format:config": ["tsconfig.sytui.json"],
    } as const;
    for (const [lane, targets] of Object.entries(formatLaneTargets)) {
      for (const target of targets) {
        expect(rootScripts[lane], `${lane} does not name ${target}`).toContain(target);
      }
    }

    const vitestConfig = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    expect(vitestConfig).toContain('"packages/**"');
    expect(vitestConfig).toContain('"test/sytui-*.test.ts"');
    expect(rootScripts["sytui:lint:tests"]).toBeUndefined();
    expect(rootScripts["sytui:format:tests"]).toBeUndefined();
    expect(readFileSync(join(ROOT, "tsconfig.sytui.json"), "utf8")).not.toContain(
      '"test/sytui-*.test.ts"',
    );
  });

  it("keeps every active non-package lint lane populated and type-aware", () => {
    const lintConfig = join(ROOT, "packages/sytui-oxlint.json");
    const tsconfig = join(ROOT, "tsconfig.sytui.json");
    const oxlint = join(ROOT, "node_modules/.bin/oxlint");
    for (const [name, targets] of ACTIVE_NON_PACKAGE_LINT_LANES) {
      const output = execFileSync(
        oxlint,
        [
          "--config",
          lintConfig,
          "--tsconfig",
          tsconfig,
          "--type-aware",
          "--debug",
          "files",
          "--no-error-on-unmatched-pattern",
          ...targets,
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      expect(output.trim(), `${name} lint lane must select files`).not.toBe("");
    }
  });

  it("makes the standalone gate explicit and complete", () => {
    const check = rootScripts["sytui:check"];
    expect(check).toBeTypeOf("string");
    for (const stage of SYTUI_STANDALONE_STAGES) {
      expect(rootScripts[stage], `${stage} is missing from package.json`).toBeTypeOf("string");
    }
    const stages = directStages(scriptValue("sytui:check"));
    expect(new Set(stages)).toEqual(new Set(SYTUI_STANDALONE_STAGES));
    expect(
      [...reachableStages(rootScripts, "sytui:check")].every((stage) => stage.startsWith("sytui:")),
    ).toBe(true);
  });

  it("keeps the fast developer gate bounded and out of the release gate", () => {
    const fastCheck = scriptValue("sytui:check:fast");
    expect(fastCheck).toBeTypeOf("string");
    expect(fastCheck).toBe("node scripts/sytui/fast-gate.mjs");
    expect(rootScripts["sytui:check"]).toBe("npm run sytui:check:fast");

    const fastGate = readFileSync(join(ROOT, "scripts/sytui/fast-gate.mjs"), "utf8");
    expect(fastGate).toContain("FAST_GATE_STAGE_DEADLINES");
    expect(fastGate).toContain("FAST_GATE_TOTAL_TIMEOUT_MS");
    for (const stage of SYTUI_FAST_STAGES) {
      expect(fastGate, `${stage} is missing from fast-gate.mjs`).toContain(`name: "${stage}"`);
    }
    expect(fastGate).not.toContain("sytui:testing:package:");
    expect(rootScripts["sytui:lint"]).not.toContain("npm run sytui:build");
    expect(rootScripts["sytui:lint:fast"]).not.toContain("npm run sytui:build");

    const fastScriptTest = rootScripts["sytui:script:test:fast"];
    const expectedFastScriptTest = `node --test --test-concurrency=8 --test-timeout=120000 ${SYTUI_FAST_SCRIPT_TEST_RUN_FILES.map((file) => `scripts/sytui/${file}`).join(" ")}`;
    expect(fastScriptTest).toBe(expectedFastScriptTest);
    for (const file of SYTUI_FAST_SCRIPT_TEST_FILES) {
      expect(fastScriptTest).toContain(`scripts/sytui/${file}`);
    }
    for (const file of SYTUI_LONG_EXTERNAL_RELEASE_LAB_TEST_FILES) {
      expect(fastScriptTest).not.toContain(`scripts/sytui/${file}`);
    }
    const fastContractScriptTest = rootScripts["sytui:script:test:fast:contracts"];
    expect(fastContractScriptTest).toBe(
      `node --test --test-concurrency=1 --test-timeout=120000 --test-name-pattern='${SYTUI_FAST_CONTRACT_TEST_NAME_PATTERN}' ${SYTUI_FAST_CONTRACT_TEST_FILES.map((file) => `scripts/sytui/${file}`).join(" ")}`,
    );
    for (const file of SYTUI_FAST_CONTRACT_TEST_FILES) {
      expect(fastContractScriptTest).toContain(`scripts/sytui/${file}`);
    }
    expect(fastContractScriptTest).toContain(
      `--test-name-pattern='${SYTUI_FAST_CONTRACT_TEST_NAME_PATTERN}'`,
    );
    expect(rootScripts["sytui:script:test"]).toBe(SYTUI_SCRIPT_TEST_COMMAND);
    expect(directStages(scriptValue("sytui:check"))).toEqual(new Set(["sytui:check:fast"]));
  });

  it("executes every standalone SyTUI script test", () => {
    const scriptTest = rootScripts["sytui:script:test"];
    expect(scriptTest).toBe(SYTUI_SCRIPT_TEST_COMMAND);
    expect(rootScripts["sytui:lint:scripts:tests"]).not.toContain(
      "--allow vitest/no-conditional-in-test",
    );
    // These harnesses use Node's built-in test API; scope the Vitest exception
    // to this directory rather than weakening the lint lane globally.
    expect(readFileSync(join(ROOT, "packages/sytui-oxlint.json"), "utf8")).toMatch(
      /"files":\s*\[\s*"\*\*\/scripts\/sytui\/\*\*\/\*\.test\.mjs"\s*\],\s*"rules":\s*\{\s*"vitest\/no-conditional-in-test":\s*"off"\s*\}/u,
    );
    expect(SYTUI_SCRIPT_TEST_FILES.length).toBeGreaterThan(0);
    expect(SYTUI_SCRIPT_TEST_FILES).toEqual(EXPECTED_SYTUI_SCRIPT_TEST_FILES);

    const checkStages = directStages(scriptValue("sytui:check"));
    expect(checkStages).toContain("sytui:check:fast");
    expect(scriptValue("sytui:check:fast")).toContain("scripts/sytui/fast-gate.mjs");

    const checkReferences = stageReferences(scriptValue("sytui:check"));
    expect(new Set(checkReferences).size).toBe(checkReferences.length);
    expect(scriptValue("sytui:check")).not.toContain("sytui:testing:package:");
    const fastReferences = stageReferences(scriptValue("sytui:check:fast"));
    expect(new Set(fastReferences).size).toBe(fastReferences.length);
    expect(scriptValue("sytui:script:test:fast")).not.toContain("ticket-runner.test.mjs");
    expect(scriptValue("sytui:script:test:fast")).not.toContain("sytui:script:test:fast:contracts");
  });

  /* Oxfmt removes empty lines inside JSON objects; keep the SyTUI scripts as a
   * final contiguous namespace block and assert that formatter-safe boundary. */
  it("keeps the SyTUI scripts in a final namespace block", () => {
    const packageText = readFileSync(join(ROOT, "package.json"), "utf8");
    const sypiEnd = packageText.indexOf('    "check:tests":');
    const sytuiStart = packageText.indexOf('    "sytui:check":');
    expect(sypiEnd).toBeGreaterThanOrEqual(0);
    expect(sytuiStart).toBeGreaterThan(sypiEnd);
    expect(packageText.slice(sypiEnd, sytuiStart)).toMatch(/"check:tests":[^\n]*,\n$/u);

    const scriptsEnd = packageText.indexOf('\n  },\n  "dependencies"', sytuiStart);
    expect(scriptsEnd).toBeGreaterThan(sytuiStart);
    const keysAfterBoundary = packageScriptKeys(packageText, sytuiStart, scriptsEnd);
    expect(keysAfterBoundary.length).toBeGreaterThan(0);
    expect(keysAfterBoundary.every(isSytuiScriptName)).toBe(true);
  });

  it("keeps package work scoped and preserves the P0-03 package runner", () => {
    const packageBuild = rootScripts["sytui:package:build"];
    const packageTest = rootScripts["sytui:package:test"];
    for (const directory of SYTUI_PACKAGE_DIRECTORIES) {
      const buildCommand = `npm --prefix packages/${directory} run build`;
      expect(countOccurrences(packageBuild, buildCommand)).toBe(1);
      const packageScripts = readScripts(`packages/${directory}/package.json`);
      const target = packageTarget(directory);
      expect(packageScripts.lint).toBe(`oxlint --type-aware --deny-warnings ${target}`);
      expect(packageScripts.format).toBe(`oxfmt --config ../../.oxfmtrc.json --write ${target}`);
      expect(packageScripts["format:check"]).toBe(
        `oxfmt --config ../../.oxfmtrc.json --check ${target}`,
      );
      const suffix = directory.slice("sytui-".length);
      expect(rootScripts[`sytui:package:lint:${suffix}`]).toBe(
        `npm --prefix packages/${directory} run lint`,
      );
      expect(rootScripts[`sytui:package:format:${suffix}`]).toBe(
        `npm --prefix packages/${directory} run format`,
      );
      expect(rootScripts[`sytui:package:format:check:${suffix}`]).toBe(
        `npm --prefix packages/${directory} run format:check`,
      );
    }
    for (const directory of SYTUI_TEST_PACKAGE_DIRECTORIES) {
      const suffix = directory.slice("sytui-".length);
      expect(packageTest).toContain(`sytui:package:test:${suffix}`);
      expect(countOccurrences(packageTest, `sytui:package:test:${suffix}`)).toBe(1);
      expect(rootScripts[`sytui:package:test:${suffix}`]).toBe(
        `npm --prefix packages/${directory} run test`,
      );
    }
    expect(packageBuild).not.toContain("npm run build");
    expect(packageTest).not.toContain("npm run test");
    expect(rootScripts["sytui:testing:package:build"]).toBeUndefined();
    expect(rootScripts["sytui:testing:package:test"]).toBeUndefined();
    expect(rootScripts["sytui:artifacts:check"]).toBe(
      "npm --prefix packages/sytui-spec run artifacts:check",
    );
    expect(rootScripts["sytui:example:check"]).toBe(
      'npm_config_cache="${TMPDIR:-/tmp}/sytui-npm-cache" npm --prefix examples/sytui-third-party run sytui:check && npm_config_cache="${TMPDIR:-/tmp}/sytui-second-consumer-npm-cache" npm --prefix examples/sytui-second-consumer run sytui:check && npm_config_cache="${TMPDIR:-/tmp}/sytui-independent-conformance-npm-cache" npm --prefix examples/sytui-independent-conformance run sytui:check && npm_config_cache="${TMPDIR:-/tmp}/sytui-showcase-npm-cache" npm --prefix examples/sytui-showcase run sytui:check',
    );
    expect(rootScripts["sytui:showcase"]).toBe(
      "npm --prefix examples/sytui-showcase run sytui:run",
    );
    expect(rootScripts["sytui:test"]).toBe("node scripts/sytui/ticket-runner.mjs test");
    expect(rootScripts["typecheck:sytui"]).toBe("npm run sytui:typecheck");
    expect(rootScripts["lint:sytui"]).toBe("npm run sytui:lint");
    expect(rootScripts["format:sytui:check"]).toBe("npm run sytui:format:check");
    expect(rootScripts["boundaries:sytui"]).toBe("npm run sytui:boundaries");
    expect(rootScripts["errors:sytui"]).toBe("npm run sytui:errors");
    expect(rootScripts["test:sytui"]).toBe("npm run sytui:package:test");
    expect(rootScripts["artifacts:sytui:check"]).toBe("npm run sytui:artifacts:check");

    const packageScripts = readScripts("packages/sytui-spec/package.json");
    expect(packageScripts["ticket:p0-03"]).toBe("npm run test && npm run artifacts:check");
  });

  it("discovers the private facade without admitting SyPi packages", () => {
    const buildScript = readFileSync(join(ROOT, "scripts/sytui/build-packages.mjs"), "utf8");
    expect(buildScript).toContain('(entry.name !== "sytui" && !entry.name.startsWith("sytui-"))');

    const packageDirectories = readdirSync(join(ROOT, "packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((directory) => /^sytui(?:-|$)/u.test(directory));
    expect(packageDirectories).toContain("sytui");
    expect(packageDirectories).not.toContain("tui");
  });

  it("executes real positive and negative nested lint and format cases", () => {
    const directory = mkdtempSync(join(TEST_TMP_ROOT, "sytui-script-topology-"));
    const lintConfig = join(ROOT, "packages/sytui-oxlint.json");
    const formatterConfig = join(ROOT, ".oxfmtrc.json");
    const oxlint = join(ROOT, "node_modules/.bin/oxlint");
    const oxfmt = join(ROOT, "node_modules/.bin/oxfmt");
    try {
      const goodLint = join(directory, "good.ts");
      const badLint = join(directory, "bad.ts");
      const badAwait = join(directory, "bad-await.ts");
      const badSuppression = join(directory, "bad-suppression.ts");
      const goodFormat = join(directory, "good-format.ts");
      const badFormat = join(directory, "bad-format.ts");
      writeFileSync(goodLint, 'export const value: string = "ok";\n');
      writeFileSync(badLint, 'export const value: any = "bad";\n');
      writeFileSync(
        badAwait,
        'export async function missingAwait(): Promise<string> { return "bad"; }\n',
      );
      writeFileSync(
        badSuppression,
        ["// eslint", "-disable-next-line no-console\nexport const value = 1;\n"].join(""),
      );
      writeFileSync(goodFormat, "export const object = { value: 1 };\n");
      writeFileSync(badFormat, "export const object={value:1}\n");

      expect(
        runTool(oxlint, [
          "--config",
          lintConfig,
          "--type-aware",
          "--deny-warnings",
          "--report-unused-disable-directives",
          "--no-error-on-unmatched-pattern",
          goodLint,
        ]).status,
      ).toBe(0);
      expect(
        runTool(oxlint, [
          "--config",
          lintConfig,
          "--type-aware",
          "--deny-warnings",
          "--report-unused-disable-directives",
          "--no-error-on-unmatched-pattern",
          badLint,
        ]).status,
      ).not.toBe(0);
      for (const badFile of [badAwait, badSuppression]) {
        expect(
          runTool(oxlint, [
            "--config",
            lintConfig,
            "--type-aware",
            "--deny-warnings",
            "--report-unused-disable-directives",
            "--no-error-on-unmatched-pattern",
            badFile,
          ]).status,
        ).not.toBe(0);
      }

      const badUnsafe = join(ROOT, "packages/sytui-spec/test/.sytui-lint-negative.ts");
      writeFileSync(badUnsafe, 'const value: any = "bad";\nexport const output: string = value;\n');
      try {
        expect(
          runTool(oxlint, [
            "--config",
            lintConfig,
            "--tsconfig",
            join(ROOT, "packages/sytui-spec/tsconfig.json"),
            "--type-aware",
            "--deny-warnings",
            "--report-unused-disable-directives",
            "--no-error-on-unmatched-pattern",
            badUnsafe,
          ]).status,
        ).not.toBe(0);
      } finally {
        rmSync(badUnsafe, { force: true });
      }
      expect(runTool(oxfmt, ["--config", formatterConfig, "--check", goodFormat]).status).toBe(0);
      expect(runTool(oxfmt, ["--config", formatterConfig, "--check", badFormat]).status).not.toBe(
        0,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 15_000);
});
