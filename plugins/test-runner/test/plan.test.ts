import { afterAll, describe, expect, it } from "vitest";
import { settings, type Framework } from "../src/config.ts";
import { detect } from "../src/detect.ts";
import type { TestCase } from "../src/model.ts";
import { plan, Refusal, type Selection } from "../src/plan.ts";
import { makeWorkspace } from "./helpers.ts";

const ws = makeWorkspace();
afterAll(() => ws.remove());
// A stand-in for each runner: only its path matters, the plan never runs it.
const STUB = ws.write("stub", "#!/bin/sh\n", true);
const config = (extra: object = {}) =>
  settings({
    commands: Object.fromEntries(
      (["vitest", "jest", "node", "pytest", "cargo", "go"] as const).map((f) => [
        f,
        [STUB, `base-${f}`],
      ]),
    ),
    ...extra,
  });
const ALL: Selection = { file: undefined, name: undefined, subset: undefined };
const failure = (id: string, name: string, file: string): TestCase => ({
  id,
  file,
  suite: [],
  name,
  status: "failed",
  durationMs: undefined,
  failure: undefined,
});
const argsOf = (framework: Framework, selection: Selection) =>
  plan(framework, selection, ws.root, config(), "/report").argv.slice(1);

describe("the command each framework gets", () => {
  it("asks for a machine-readable report and adds the filters after the runner's own command", () => {
    expect(argsOf("vitest", { ...ALL, file: "a.test.ts", name: "adds" })).toEqual([
      "base-vitest",
      "--reporter=json",
      "--outputFile=/report/report.json",
      "a.test.ts",
      "--testNamePattern=adds",
    ]);
    expect(argsOf("jest", { ...ALL, file: "a.test.js" })).toEqual([
      "base-jest",
      "--json",
      "--ci",
      "--outputFile=/report/report.json",
      "--runTestsByPath",
      "a.test.js",
    ]);
    expect(argsOf("node", { ...ALL, file: "a.test.js", name: "adds" })).toEqual([
      "base-node",
      "--test-reporter=tap",
      "--test-name-pattern=adds",
      "a.test.js",
    ]);
    expect(argsOf("pytest", { ...ALL, file: "tests/test_a.py", name: "sub" })).toEqual([
      "base-pytest",
      "--junitxml=/report/report.xml",
      "--color=no",
      "tests/test_a.py",
      "-k",
      "sub",
    ]);
    expect(argsOf("cargo", { ...ALL, name: "adds" })).toEqual([
      "base-cargo",
      "--color",
      "never",
      "adds",
    ]);
    expect(argsOf("go", ALL)).toEqual(["base-go", "-json", "./..."]);
  });

  it("maps a file to the framework's own notion of where it lives", () => {
    ws.write("pkg/x_test.go", "package pkg\n");
    expect(argsOf("go", { ...ALL, file: "pkg/x_test.go" })).toEqual(["base-go", "-json", "./pkg"]);
    expect(argsOf("go", { ...ALL, file: "pkg", name: "TestX" })).toEqual([
      "base-go",
      "-json",
      "./pkg",
      "-run",
      "TestX",
    ]);
    expect(argsOf("cargo", { ...ALL, file: "tests/api.rs" })).toEqual([
      "base-cargo",
      "--color",
      "never",
      "--test",
      "api",
    ]);
    expect(argsOf("cargo", { ...ALL, file: "src/net/tcp.rs" })).toEqual([
      "base-cargo",
      "--color",
      "never",
      "net::tcp",
    ]);
    expect(argsOf("cargo", { ...ALL, file: "src/lib.rs" })).toEqual([
      "base-cargo",
      "--color",
      "never",
    ]);
  });

  it("reruns exactly the failed tests in each framework's spelling", () => {
    const subset = [
      failure("math adds (x)", "adds (x)", "a.test.ts"),
      failure("math sub", "sub", "b.test.ts"),
    ];
    const only = { ...ALL, subset };
    expect(argsOf("vitest", only)).toEqual([
      "base-vitest",
      "--reporter=json",
      "--outputFile=/report/report.json",
      "a.test.ts",
      "b.test.ts",
      "--testNamePattern=^(?:math adds \\(x\\)|math sub)$",
    ]);
    expect(argsOf("node", only)).toEqual([
      "base-node",
      "--test-reporter=tap",
      "--test-name-pattern=^(?:adds \\(x\\))$",
      "--test-name-pattern=^(?:sub)$",
      "a.test.ts",
      "b.test.ts",
    ]);
    expect(
      argsOf("pytest", { ...ALL, subset: [failure("t/a.py::T::x[1]", "x[1]", "t/a.py")] }),
    ).toEqual(["base-pytest", "--junitxml=/report/report.xml", "--color=no", "t/a.py::T::x[1]"]);
    expect(argsOf("cargo", { ...ALL, subset: [failure("m::t", "t", "")] })).toEqual([
      "base-cargo",
      "--color",
      "never",
      "--",
      "--exact",
      "m::t",
    ]);
    expect(
      argsOf("go", { ...ALL, subset: [failure("demo/pkg\tTestSubs/neg", "neg", "")] }),
    ).toEqual(["base-go", "-json", "demo/pkg", "-run", "^(?:TestSubs)$"]);
  });

  it("describes the selection in words and hides the report path", () => {
    const shown = plan("vitest", { ...ALL, file: "a.test.ts" }, ws.root, config(), "/r");
    expect(shown.scope).toBe("file a.test.ts");
    expect(shown.command).toContain("--outputFile=<report>");
    expect(shown.command).not.toContain("/r/");
    expect(
      plan("node", { ...ALL, subset: [failure("x", "x", "")] }, ws.root, config(), "/r").scope,
    ).toBe('the failed test "x"');
    expect(() => plan("node", { ...ALL, subset: [] }, ws.root, config(), "/r")).toThrow(Refusal);
  });
});

describe("settings that change the command", () => {
  it("commands replaces the built-in start command; an uninstalled one is refused", () => {
    const own = settings({ commands: { vitest: [STUB, "exec", "vitest", "run"] } });
    expect(plan("vitest", ALL, ws.root, own, "/r").argv.slice(0, 4)).toEqual([
      STUB,
      "exec",
      "vitest",
      "run",
    ]);
    const gone = settings({ commands: { jest: ["/nonexistent/jest"] } });
    expect(() => plan("jest", ALL, ws.root, gone, "/r")).toThrow(
      "/nonexistent/jest (set for jest) is not installed",
    );
  });

  it("preferLocal decides whether the project's own runner wins", () => {
    ws.write("node_modules/.bin/jest", "#!/bin/sh\n", true);
    const saved = process.env["PATH"];
    process.env["PATH"] = "/usr/bin:/bin";
    try {
      expect(plan("jest", ALL, ws.root, settings({}), "/r").argv[0]).toBe(
        `${ws.root}/node_modules/.bin/jest`,
      );
      expect(() => plan("jest", ALL, ws.root, settings({ preferLocal: false }), "/r")).toThrow(
        /jest is not installed/u,
      );
    } finally {
      process.env["PATH"] = saved;
    }
  });
});

const find = (files: Record<string, string>) => {
  const project = makeWorkspace(files, false);
  try {
    return detect(project.root);
  } finally {
    project.remove();
  }
};

describe("detection", () => {
  it("names the frameworks the project's files name, in a fixed order", () => {
    expect(find({ "package.json": '{"devDependencies":{"vitest":"1","jest":"1"}}' })).toEqual([
      "vitest",
      "jest",
    ]);
    expect(
      find({ "package.json": '{"scripts":{"test":"NODE_ENV=test node --test test/"}}' }),
    ).toEqual(["node"]);
    expect(find({ "pyproject.toml": "[tool.pytest.ini_options]\naddopts='-q'\n" })).toEqual([
      "pytest",
    ]);
    expect(find({ "Cargo.toml": "[package]\n", "go.mod": "module x\n" })).toEqual(["cargo", "go"]);
    expect(find({ "package.json": '{"jest":{"verbose":true}}' })).toEqual(["jest"]);
    expect(find({ "vitest.config.ts": "export default {}" })).toEqual(["vitest"]);
  });

  it("finds node:test by an import when no script says so, and nothing in an empty folder", () => {
    expect(find({ "package.json": "{}", "a.test.js": 'require("node:test")' })).toEqual(["node"]);
    expect(find({ "package.json": "{ broken" })).toEqual([]);
    expect(find({})).toEqual([]);
  });
});
