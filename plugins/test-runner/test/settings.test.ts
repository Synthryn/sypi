import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { DEFAULTS, settings } from "../src/config.ts";
import { CALC, GREEN, harness, makeWorkspace, type Result } from "./helpers.ts";

const paths = (result: Result) => result.entries.map((e) => e.path).join("\n");
const request = (id: string, scope: unknown) =>
  ({ phase: "model.before_request", scope, requestId: id, instructions: ["base"] }) as never;
const fixtures = fileURLToPath(new URL("./fixtures/", import.meta.url));
const ws = makeWorkspace({ "calc.test.js": CALC, "green.test.js": GREEN });
afterAll(() => ws.remove());

describe("package settings", () => {
  it("accepts nothing, null and every default", () => {
    expect(settings(undefined)).toEqual(DEFAULTS);
    expect(settings(null)).toEqual(DEFAULTS);
    expect(settings({ ...DEFAULTS })).toEqual(DEFAULTS);
  });

  it.each([
    [{ timeoutSeconds: 0 }, "timeoutSeconds must be a whole number from 1 to 900"],
    [{ maxOutputBytes: 10 }, "maxOutputBytes must be a whole number"],
    [{ reportChars: 1.5 }, "reportChars must be a whole number from 200 to 6000"],
    [{ maxFailures: "3" }, "maxFailures must be a whole number from 1 to 50"],
    [{ showPassed: "yes" }, "showPassed must be true or false"],
    [{ framework: "mocha" }, "framework must be auto or one of"],
    [{ commands: { mocha: ["mocha"] } }, 'unknown framework "mocha"'],
    [{ commands: { vitest: [] } }, 'commands "vitest" must be a command'],
    [{ commands: { vitest: [""] } }, 'commands "vitest" must be a command'],
    [{ passEnv: ["A B"] }, "passEnv must be a list"],
    [{ panelDetailLines: 0 }, "panelDetailLines must be a whole number from 1 to 40"],
    [{ colour: true }, 'unknown setting "colour"'],
    [[], "expected an object"],
  ])("refuses %j", (value, why) => {
    expect(() => settings(value)).toThrow(why);
  });
});

describe("what a setting changes in a run", () => {
  it("maxFailures limits the failures described", async () => {
    const two = await harness(ws, { maxFailures: 2 }).invoke({});
    expect(two["text"]).toContain("✗ calc › inner › throws");
    const one = await harness(ws, { maxFailures: 1 }).invoke({});
    expect(one["text"]).toContain("✗ calc › subtracts wrongly");
    expect(one["text"]).not.toContain("✗ calc › inner › throws");
    expect(one["text"]).toContain("… 1 more failure not described");
  });

  it("reportChars bounds the failure detail the model reads", async () => {
    const small = await harness(ws, { reportChars: 200 }).invoke({});
    const large = await harness(ws, { reportChars: 6000 }).invoke({});
    expect(small["text"].length).toBeLessThanOrEqual(200);
    expect(small["text"]).not.toContain("boom");
    expect(large["text"]).toContain("boom");
  });

  it("showPassed lists the passing tests too", async () => {
    expect(paths(await harness(ws, { showPassed: false }).invoke({}))).not.toContain("✓ adds");
    expect(paths(await harness(ws, { showPassed: true }).invoke({}))).toMatch(/calc\/✓ adds {2}/u);
  });

  it("maxOutputBytes cuts a run that prints too much and the result says so", async () => {
    const noisy = makeWorkspace({
      "loud.test.js": `const test = require("node:test");
test("loud", () => { for (let i = 0; i < 400; i++) console.log("x".repeat(1000)); });
test("after", () => {});
`,
    });
    try {
      const cut = await harness(noisy, { maxOutputBytes: 64 * 1024 }).invoke({});
      expect(cut["truncated"]).toBe(true);
      expect(cut["text"]).toContain("cut at the size limit");
      const whole = await harness(noisy, { maxOutputBytes: 4 * 1024 * 1024 }).invoke({});
      expect([whole["truncated"], whole["passed"]]).toEqual([false, 2]);
    } finally {
      noisy.remove();
    }
  });

  it("passEnv hands named variables to the tests, nothing else", async () => {
    const env = makeWorkspace({
      "env.test.js": `const test = require("node:test");
const assert = require("node:assert");
test("sees the variable", () => { assert.strictEqual(process.env.TR_VISIBLE, "yes"); });
test("not the runtime's other variables", () => { assert.strictEqual(process.env.TR_HIDDEN, undefined); });
`,
    });
    process.env["TR_VISIBLE"] = "yes";
    process.env["TR_HIDDEN"] = "secret";
    try {
      const without = await harness(env, {}).invoke({});
      expect(without["summary"]).toMatch(/1 passed, 1 failed/u);
      const given = await harness(env, { passEnv: ["TR_VISIBLE"] }).invoke({});
      expect([given["ok"], given["passed"]]).toEqual([true, 2]);
      // As in a running package: the variable arrives only through the host value.
      delete process.env["TR_VISIBLE"];
      process.env["SYPI_PLUGIN_ENVIRONMENT"] = JSON.stringify({ TR_VISIBLE: "yes" });
      const handed = await harness(env, { passEnv: ["TR_VISIBLE"] }).invoke({});
      expect([handed["ok"], handed["passed"]]).toEqual([true, 2]);
    } finally {
      delete process.env["TR_VISIBLE"];
      delete process.env["TR_HIDDEN"];
      delete process.env["SYPI_PLUGIN_ENVIRONMENT"];
      env.remove();
    }
  });

  it("framework and commands pick the runner: stand-ins that print each framework's real output", async () => {
    const project = makeWorkspace({ "Cargo.toml": "[package]\nname = 'demo'\n" }, false);
    const cat = (file: string, code: number) =>
      project.write(`bin/${file}`, `#!/bin/sh\ncat ${fixtures}${file}\nexit ${code}\n`, true);
    // A reporter-file runner writes its report where it is told to.
    const reporter = (name: string, flag: string, file: string) =>
      project.write(
        `bin/${name}`,
        `#!/bin/sh\nfor a in "$@"; do case $a in ${flag}=*) cp ${fixtures}${file} "\${a#${flag}=}";; esac; done\nexit 1\n`,
        true,
      );
    const commands = {
      cargo: [cat("cargo.txt", 101)],
      go: [cat("go.jsonl", 1)],
      vitest: [reporter("vitest", "--outputFile", "vitest.json")],
      pytest: [reporter("pytest", "--junitxml", "pytest.xml")],
    };
    try {
      const app = harness(project, { commands });
      // With a Cargo.toml and no framework forced, detection finds cargo.
      const auto = await app.invoke({});
      expect(auto["summary"]).toMatch(/^cargo: 1 passed, 3 failed, 1 skipped/u);
      expect(auto["meta"].command).toMatch(/^cargo\.txt --color never/u);
      for (const [framework, summary] of [
        ["vitest", /^vitest: 1 passed, 2 failed, 1 skipped/u],
        ["go", /^go: 2 passed, 1 failed, 1 skipped/u],
        ["pytest", /^pytest: 1 passed, 1 failed, 1 skipped/u],
      ] as const) {
        app.configure({ framework, commands });
        const result = await app.invoke({});
        expect(result["summary"]).toMatch(summary);
        expect(result["meta"].framework).toBe(framework);
      }
    } finally {
      project.remove();
    }
  });

  it("tellModel decides whether a user's failed run reaches the model's next request", async () => {
    const told = harness(ws, { tellModel: true });
    await told.command("all");
    const first = await told.app.hook(request("r1", told.scope()));
    expect(first).toMatchObject({ status: "replaced" });
    const instructions = (first as unknown as { value: { instructions: string[] } }).value
      .instructions;
    expect(instructions).toHaveLength(2);
    expect(instructions[1]).toMatch(
      /^The user ran the project's tests \(all tests, `.*`\) and it did not pass: node: 3 passed, 2 failed/u,
    );
    expect(instructions[1]).toContain("✗ calc › subtracts wrongly");
    // The same request asks again (planning, then sending): same note. The next request: none.
    expect(await told.app.hook(request("r1", told.scope()))).toEqual(first);
    expect(await told.app.hook(request("r2", told.scope()))).toEqual({ status: "unchanged" });

    const silent = harness(ws, { tellModel: false });
    await silent.command("all");
    expect(await silent.app.hook(request("r1", silent.scope()))).toEqual({ status: "unchanged" });

    // A green run has nothing to report, and a run the model asked for needs no note.
    const green = harness(ws, { tellModel: true });
    await green.command("green.test.js");
    expect(await green.app.hook(request("r1", green.scope()))).toEqual({ status: "unchanged" });
    const asked = harness(ws, { tellModel: true });
    await asked.invoke({});
    expect(await asked.app.hook(request("r1", asked.scope()))).toEqual({ status: "unchanged" });
  });
});
