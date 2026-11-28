import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "../src/parsers/index.ts";
import type { Framework } from "../src/config.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const input = (
  over: Partial<{ root: string; stdout: string; stderr: string; report: string }>,
) => ({
  root: "/work",
  stdout: "",
  stderr: "",
  report: "",
  ...over,
});
const named = (framework: Framework, over: Parameters<typeof input>[0]) =>
  parse(framework, input(over));

describe("vitest", () => {
  const { tests, errors } = named("vitest", { report: fixture("vitest.json") });

  it("keeps suites, statuses and durations", () => {
    expect(errors).toEqual([]);
    expect(tests.map((t) => [t.suite.join("/"), t.name, t.status])).toEqual([
      ["math", "adds", "passed"],
      ["math", "multiplies wrongly", "failed"],
      ["math", "divides", "skipped"],
      ["math/nested", "compares strings", "failed"],
    ]);
    expect(tests[0]?.durationMs).toBeGreaterThan(0);
    expect(tests[2]?.durationMs).toBeUndefined();
    expect(tests[0]?.file).toBe("math.test.ts");
  });

  it("gives the failure's location, message and the two sides", () => {
    const failure = tests[3]?.failure;
    expect(failure?.file).toBe("math.test.ts");
    expect(failure?.line).toBe(7);
    expect(failure?.message).toContain("expected 'hello' to be 'help'");
    expect(failure?.actual).toBe("'hello'");
    expect(failure?.expected).toBe("'help'");
    expect(failure?.details).not.toContain("    at ");
  });

  it("reads the two sides of a deep equality", () => {
    const failure = tests[1]?.failure;
    expect(failure?.actual).toBe("{ a: 1, b: [ 1, 2 ] }");
    expect(failure?.expected).toBe("{ a: 1, b: [ 1, 3 ] }");
  });

  it("is empty for a report that never arrived", () => {
    expect(named("vitest", { report: "" })).toEqual({ tests: [], errors: [] });
    expect(named("vitest", { report: "{ cut off" })).toEqual({ tests: [], errors: [] });
  });
});

describe("jest", () => {
  const { tests, errors } = named("jest", { report: fixture("jest.json") });

  it("maps pending and todo to skipped and reports a file that did not load", () => {
    expect(tests.map((t) => t.status)).toEqual(["passed", "failed", "skipped"]);
    expect(errors).toEqual([
      "src/broken.test.js: Cannot find module './missing' from 'src/broken.test.js'",
    ]);
  });

  it("strips colour codes and reads Expected/Received", () => {
    const failure = tests[1]?.failure;
    expect(failure?.message).toBe("Error: expect(received).toBe(expected) // Object.is equality");
    expect(failure?.expected).toBe("4");
    expect(failure?.actual).toBe("3");
    expect(failure?.file).toBe("src/sum.test.js");
    expect(failure?.line).toBe(12);
  });
});

describe("node:test (TAP)", () => {
  const { tests } = named("node", { stdout: fixture("node.tap") });

  it("builds nesting from the subtest lines and drops suites that only hold failures", () => {
    expect(tests.map((t) => [t.suite.join("/"), t.name, t.status])).toEqual([
      ["calc", "adds", "passed"],
      ["calc", "subtracts wrongly", "failed"],
      ["calc", "skipped one", "skipped"],
      ["calc/inner", "throws", "failed"],
    ]);
    expect(tests[0]?.file).toBe("calc.test.js");
    expect(tests[0]?.durationMs).toBeCloseTo(0.339, 2);
  });

  it("takes expected and actual from the diagnostics and the line from the stack", () => {
    const failure = tests[1]?.failure;
    expect(failure?.expected).toContain("1: 3");
    expect(failure?.actual).toContain("1: 2");
    expect(failure?.file).toBe("calc.test.js");
    expect(failure?.line).toBe(5);
    expect(tests[3]?.failure?.message).toBe("boom");
  });
});

describe("pytest (JUnit)", () => {
  const root = mkdtempSync(join(tmpdir(), "tr-pytest-"));
  mkdirSync(join(root, "tests"));
  writeFileSync(join(root, "tests/test_math.py"), "");
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const { tests, errors } = named("pytest", { root, report: fixture("pytest.xml") });

  it("finds the file and class from the dotted classname", () => {
    expect(tests.map((t) => [t.file, t.suite.join("."), t.name, t.status])).toEqual([
      ["tests/test_math.py", "", "test_add", "passed"],
      ["tests/test_math.py", "TestCalc", "test_sub[1-2]", "failed"],
      ["tests/test_math.py", "", "test_later", "skipped"],
    ]);
    expect(tests[1]?.id).toBe("tests/test_math.py::TestCalc::test_sub[1-2]");
    expect(tests[1]?.durationMs).toBeCloseTo(4, 3);
  });

  it("uses pytest's own E lines, the traceback's last line and the assert sides", () => {
    const failure = tests[1]?.failure;
    expect(failure?.details).toBe("assert 1 == 2");
    expect(failure?.file).toBe("tests/test_math.py");
    expect(failure?.line).toBe(9);
    expect([failure?.actual, failure?.expected]).toEqual(["1", "2"]);
  });

  it("reports a collection error as a problem of the run, not a test", () => {
    expect(errors).toEqual(["tests/test_broken.py: collection failure"]);
  });
});

describe("cargo test", () => {
  const { tests, errors } = named("cargo", {
    stdout: fixture("cargo.txt"),
    stderr: fixture("cargo.stderr"),
  });

  it("reads each test line and splits the module path", () => {
    const byName = Object.fromEntries(tests.map((t) => [t.id, t]));
    expect(byName["tests::adds"]?.status).toBe("passed");
    expect(byName["tests::slow"]?.status).toBe("skipped");
    // Only a panic names its file; the tests of the same module are placed beside it.
    expect(byName["tests::adds"]?.file).toBe("src/lib.rs");
    expect(byName["tests::nested::panics"]?.suite).toEqual(["tests", "nested"]);
    expect(byName["tests::nested::panics"]?.name).toBe("panics");
    expect(errors).toEqual([]);
  });

  it("takes the panic's message, place and the assert_eq sides", () => {
    const failure = tests.find((t) => t.id === "tests::adds_wrongly")?.failure;
    expect(failure?.message).toBe("assertion `left == right` failed");
    expect(failure?.file).toBe("src/lib.rs");
    expect(failure?.line).toBe(6);
    expect([failure?.actual, failure?.expected]).toEqual(["3", "4"]);
    const words = tests.find((t) => t.id === "tests::nested::strings")?.failure;
    expect(words?.message).toBe("assertion `left == right` failed: words differ");
    expect([words?.actual, words?.expected]).toEqual(['"hello"', '"help"']);
    expect(tests.find((t) => t.id === "tests::nested::panics")?.failure?.message).toBe("boom 7");
  });

  it("names a compile error when no test ran", () => {
    const broken = named("cargo", {
      stdout: "",
      stderr:
        "error[E0425]: cannot find value `x` in this scope\n --> src/lib.rs:3:5\nerror: could not compile `demo`\n",
    });
    expect(broken.tests).toEqual([]);
    expect(broken.errors[0]).toBe("error[E0425]: cannot find value `x` in this scope");
  });
});

describe("go test -json", () => {
  const root = mkdtempSync(join(tmpdir(), "tr-go-"));
  writeFileSync(join(root, "go.mod"), "module demo\n");
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const { tests } = named("go", { root, stdout: fixture("go.jsonl") });

  it("drops a parent that failed only through its subtest", () => {
    expect(tests.map((t) => [t.suite.join("/"), t.name, t.status])).toEqual([
      ["demo", "TestAdds", "passed"],
      ["demo/TestSubs", "neg", "failed"],
      ["demo/TestSubs", "zero", "passed"],
      ["demo", "TestSkipMe", "skipped"],
    ]);
    expect(tests[1]?.id).toBe("demo\tTestSubs/neg");
    // Go names no file for a passing test; the package's failures all point at one file.
    expect(tests.map((t) => t.file)).toEqual(Array(4).fill("calc_test.go"));
  });

  it("takes the message from the test's output without the framing lines", () => {
    const failure = tests[1]?.failure;
    expect(failure?.message).toBe("calc_test.go:9: got -1, want 1");
    expect(failure?.file).toBe("calc_test.go");
    expect(failure?.line).toBe(9);
    expect([failure?.actual, failure?.expected]).toEqual(["-1", "1"]);
  });

  it("explains a package that did not build", () => {
    const lines = [
      { Action: "output", Package: "demo", Output: "# demo [demo.test]\n" },
      { Action: "output", Package: "demo", Output: "./calc_test.go:5:2: undefined: foo\n" },
      { Action: "output", Package: "demo", Output: "FAIL\tdemo [build failed]\n" },
      { Action: "fail", Package: "demo", Elapsed: 0 },
    ].map((event) => JSON.stringify(event));
    const built = named("go", { root, stdout: lines.join("\n") });
    expect(built.tests).toEqual([]);
    expect(built.errors).toEqual(["demo: # demo [demo.test]\n./calc_test.go:5:2: undefined: foo"]);
  });
});
