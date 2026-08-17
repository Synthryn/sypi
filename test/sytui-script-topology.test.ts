import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseJsonStrict } from "../packages/sytui-spec/src/json.ts";
import { directStages, reachableStages } from "../tooling/gate-stages.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

interface Manifest {
  readonly scripts?: Readonly<Record<string, string>>;
}

function readJson(path: string): Manifest {
  const parsed = parseJsonStrict(readFileSync(join(ROOT, path), "utf8"));
  if (!parsed.ok) throw new Error(`strict JSON parse failed: ${parsed.error.code}`);
  if (typeof parsed.value !== "object" || parsed.value === null || Array.isArray(parsed.value)) {
    throw new Error(`${path} must contain a JSON object`);
  }
  const scriptsValue = parsed.value["scripts"];
  if (scriptsValue === undefined) return {};
  if (typeof scriptsValue !== "object" || scriptsValue === null || Array.isArray(scriptsValue)) {
    throw new Error(`${path} scripts must be a JSON object`);
  }
  const scripts: Record<string, string> = {};
  for (const [name, script] of Object.entries(scriptsValue)) {
    if (typeof script !== "string") throw new Error(`${path} script ${name} must be a string`);
    scripts[name] = script;
  }
  return { scripts };
}

const rootScripts = readJson("package.json").scripts ?? {};
const SYPI_GATES = ["check", "test", "check:static", "check:tests", "test:packages"];
const SYTUI_STANDALONE_STAGES = [
  "sytui:typecheck",
  "sytui:lint",
  "sytui:format:check",
  "sytui:boundaries",
  "sytui:errors",
  "sytui:package:build",
  "sytui:package:test",
  "sytui:artifacts:check",
];

describe("SyTUI script topology", () => {
  it("keeps SyTUI out of every SyPi gate command graph", () => {
    for (const gate of SYPI_GATES) {
      const stages = new Set([gate, ...reachableStages(rootScripts, gate)]);
      for (const stage of stages) {
        expect(rootScripts[stage], `${stage} is missing from package.json`).toBeTypeOf("string");
        expect(rootScripts[stage], `${stage} invokes SyTUI`).not.toMatch(/sytui|packages\/sytui/iu);
      }
    }
  });

  it("makes the standalone gate explicit and complete", () => {
    const check = rootScripts["sytui:check"];
    expect(check).toBeTypeOf("string");
    for (const stage of SYTUI_STANDALONE_STAGES) {
      expect(rootScripts[stage], `${stage} is missing from package.json`).toBeTypeOf("string");
    }
    const stages = directStages(check ?? "");
    expect([...stages].toSorted()).toEqual(SYTUI_STANDALONE_STAGES.toSorted());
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
    expect(packageText.slice(sytuiStart)).toMatch(
      /"sytui:phase": "node scripts\/sytui\/ticket-runner\.mjs phase"\n  \},/u,
    );
  });

  it("keeps package work scoped and preserves the P0-03 package runner", () => {
    expect(rootScripts["sytui:package:build"]).toBe("npm --prefix packages/sytui-spec run build");
    expect(rootScripts["sytui:package:test"]).toBe("npm --prefix packages/sytui-spec run test");
    expect(rootScripts["sytui:artifacts:check"]).toBe(
      "npm --prefix packages/sytui-spec run artifacts:check",
    );
    expect(rootScripts["sytui:test"]).toBe("node scripts/sytui/ticket-runner.mjs test");

    const packageScripts = readJson("packages/sytui-spec/package.json").scripts ?? {};
    expect(packageScripts["ticket:p0-03"]).toBe("npm run test && npm run artifacts:check");
  });
});
