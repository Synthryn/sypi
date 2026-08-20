import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseJsonStrict } from "../src/json.ts";
import { directStages, reachableStages } from "../../../tooling/gate-stages.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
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
  "spec/sytui/**",
  "tsconfig.sytui.json",
  ".github/workflows/sytui-*.yml",
] as const;
const SYTUI_LINT_SURFACES = [
  "packages/sytui-*",
  "scripts/sytui",
  "benchmarks/sytui",
  "examples/sytui-third-party",
  "test/sytui-*",
] as const;
const SYTUI_STANDALONE_STAGES = [
  "sytui:typecheck",
  "sytui:lint",
  "sytui:format:check",
  "sytui:boundaries",
  "sytui:errors",
  "sytui:quality",
  "sytui:quality:test",
  "sytui:package:build",
  "sytui:package:test",
  "sytui:testing:package:build",
  "sytui:testing:package:test",
  "sytui:artifacts:check",
  "sytui:runner:test",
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
const SYTUI_TEST_PACKAGE_DIRECTORIES = SYTUI_PACKAGE_DIRECTORIES.filter(
  (directory) => directory !== "sytui-ui",
);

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
    for (const surface of SYTUI_LINT_SURFACES) expect(sytuiLint).toContain(surface);
    const sytuiFormat = scriptValue("sytui:format:check");
    for (const surface of SYTUI_SURFACES) {
      const path = surface.replace(/^!|\/\*\*$/gu, "");
      expect(sytuiFormat).toContain(path);
    }

    const vitestConfig = readFileSync(join(ROOT, "vitest.config.ts"), "utf8");
    expect(vitestConfig).toContain('"packages/**"');
    expect(vitestConfig).toContain('"test/sytui-*.test.ts"');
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
      expect(packageBuild).toContain(`npm --prefix packages/${directory} run build`);
    }
    for (const directory of SYTUI_TEST_PACKAGE_DIRECTORIES) {
      const suffix = directory.slice("sytui-".length);
      expect(packageTest).toContain(`sytui:package:test:${suffix}`);
      expect(rootScripts[`sytui:package:test:${suffix}`]).toBe(
        `npm --prefix packages/${directory} run test`,
      );
    }
    expect(packageBuild).not.toContain("npm run build");
    expect(packageTest).not.toContain("npm run test");
    expect(rootScripts["sytui:artifacts:check"]).toBe(
      "npm --prefix packages/sytui-spec run artifacts:check",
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
});
