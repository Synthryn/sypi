import { afterAll, describe, expect, it, onTestFinished } from "vitest";
import { CALC, GREEN, harness, makeWorkspace } from "./helpers.ts";

const ws = makeWorkspace({ "calc.test.js": CALC });
afterAll(() => ws.remove());

describe("tests.run with node:test", () => {
  it("runs everything and returns the tree with the failures described", async () => {
    const app = harness(ws);
    const result = await app.invoke({});
    expect(result["ok"]).toBe(false);
    expect([result["passed"], result["failed"], result["skipped"]]).toEqual([1, 2, 1]);
    expect(result["summary"]).toMatch(/^node: 1 passed, 2 failed, 1 skipped in /u);
    expect(result["meta"].framework).toBe("node");
    expect(result["entries"].map((e: { path: string }) => e.path)).toEqual([
      expect.stringMatching(
        /^calc\.test\.js {2}2 failed, 1 passed, 1 skipped\/calc\/✗ subtracts wrongly {2}/u,
      ),
      expect.stringMatching(
        /^calc\.test\.js {2}2 failed, 1 passed, 1 skipped\/calc\/○ skipped one$/u,
      ),
      expect.stringMatching(/\/calc\/inner\/✗ throws {2}/u),
    ]);
    const text = result["text"];
    expect(text).toContain("✗ calc › subtracts wrongly  (calc.test.js:5)");
    expect(text).toContain("expected → actual:");
    expect(text).toContain("- ");
    expect(text).toContain("boom");
  });

  it("narrows to a file, then to a name, and refuses what is not in the workspace", async () => {
    // Its own project: a second test file in the shared one would change the other tests' counts.
    const two = makeWorkspace({ "calc.test.js": CALC, "green.test.js": GREEN });
    onTestFinished(() => two.remove());
    const app = harness(two);
    const file = await app.invoke({ file: "green.test.js" });
    expect([file["passed"], file["failed"]]).toEqual([2, 0]);
    expect(file["ok"]).toBe(true);
    expect(file["meta"].scope).toBe("file green.test.js");
    const named = await app.invoke({ name: "^also" });
    expect(named["count"]).toBe(1);
    expect(named["meta"].scope).toBe('tests matching "^also"');
    const outside = await app.invoke({ file: "../elsewhere.test.js" });
    expect(outside["summary"]).toMatch(/not a file or folder inside the workspace/u);
    const flag = await app.invoke({ name: "--import=evil" });
    expect(flag["summary"]).toMatch(/must not start with a dash/u);
    await expect(app.invoke({ unknown: 1 })).resolves.toMatchObject({
      summary: "Not run: Invalid input",
    });
  });

  it("passes a file named like an option as a path, not an option", async () => {
    const odd = makeWorkspace({ "-odd.test.js": GREEN });
    try {
      const result = await harness(odd).invoke({ file: "-odd.test.js" });
      expect(result.meta.scope).toBe("file ./-odd.test.js");
      expect(result.meta.command).toMatch(/ \.\/-odd\.test\.js$/u);
    } finally {
      odd.remove();
    }
  });

  it("onlyFailed runs just the failures of the last run and says so when there are none", async () => {
    const app = harness(ws);
    expect((await app.invoke({ onlyFailed: true }))["summary"]).toMatch(/No run to repeat/u);
    await app.invoke({});
    const again = await app.invoke({ onlyFailed: true });
    expect(again["meta"].scope).toBe("the 2 failed tests");
    expect(again["count"]).toBe(2);
    expect(again["failed"]).toBe(2);
    ws.write(
      "calc.test.js",
      CALC.replace("{ a: 1, b: [1, 3] }", "{ a: 1, b: [1, 2] }").replace(
        'throw new Error("boom");',
        "",
      ),
    );
    const fixed = await app.invoke({ onlyFailed: true });
    expect([fixed["ok"], fixed["passed"], fixed["failed"]]).toEqual([true, 2, 0]);
    // The last run is green now, so there is nothing left to repeat.
    expect((await app.invoke({ onlyFailed: true }))["summary"]).toBe(
      "Not run: There is no failed test to run again",
    );
    ws.write("calc.test.js", CALC);
  });

  it("says what is missing when no framework is found", async () => {
    const empty = makeWorkspace({}, false);
    try {
      const app = harness(empty);
      expect((await app.invoke({}))["summary"]).toMatch(/^Not run: No test framework found/u);
      app.configure({ framework: "cargo", commands: { cargo: ["/nonexistent/cargo", "test"] } });
      expect((await app.invoke({}))["summary"]).toBe(
        "Not run: /nonexistent/cargo (set for cargo) is not installed",
      );
    } finally {
      empty.remove();
    }
  });

  it("keeps the run for a later process: the panel knows the failures after a restart", async () => {
    const first = harness(ws, {}, `${ws.data}/restart`);
    await first.invoke({});
    const second = harness(ws, {}, `${ws.data}/restart`);
    expect(second.store.last()?.tests.filter((t) => t.status === "failed")).toHaveLength(2);
    expect((await second.invoke({ onlyFailed: true }))["failed"]).toBe(2);
  });
});
