import { afterEach, describe, expect, it } from "vitest";
import { Refusal } from "../src/consumer.ts";
import { app, cleanup, workspace } from "./helpers.ts";
import { repo } from "./fixture.ts";

afterEach(cleanup);

describe("metrics.query", () => {
  it("ranks hotspots by complexity times commits and says what the score is made of", async () => {
    const box = repo();
    const { text, hotspots, files } = await app(box.dir, box.data).query({ view: "hotspots" });
    const order = text.split("\n").filter((line) => line.includes("score"));
    expect(order.map((line) => line.split(/\s+/u).at(-1))).toEqual([
      "src/hot.ts",
      "src/calm.ts",
      "src/busy.ts",
    ]);
    expect(order[0]).toContain("score 27  complexity 9  3 commits");
    expect(order[1]).toContain("score 9  complexity 9  1 commits");
    expect(hotspots).toBe(3);
    expect(files).toBe(4);
  });

  it("leaves out commits older than the window and follows the days argument", async () => {
    const box = repo();
    const { query } = app(box.dir, box.data);
    expect((await query({ view: "churn", days: 400 })).text).toContain("lib/old.py");
    expect((await query({ view: "churn", days: 90 })).text).not.toContain("lib/old.py");
    expect((await query({ view: "churn", days: 90 })).text).toContain("src/calm.ts");
    const recent = (await query({ view: "churn", days: 10 })).text;
    expect(recent).toContain("3 commits in the last 10 days");
    expect(recent).not.toContain("src/calm.ts");
  });

  it("answers for one file with its functions, worst first, and where they are", async () => {
    const box = repo();
    const { text } = await app(box.dir, box.data, { warnAt: 8 }).query({ file: "hot.ts" });
    expect(text).toContain("src/hot.ts (ts)");
    expect(text).toContain("3 commits");
    expect(text).toMatch(
      /Functions[^\n]*\n {2}9 {2}1-10 {2}tangleHot {2}\(consider splitting\)\n {2}1 {2}11-13 {2}plain/u,
    );
  });

  it("gives an overview with languages, hotspots and the most complex functions", async () => {
    const box = repo();
    const { text } = await app(box.dir, box.data).query({});
    expect(text).toContain("Languages:");
    expect(text).toContain("TypeScript: 3 files");
    expect(text).toContain("Python: 1 files");
    expect(text).toContain(
      "Most complex functions:\n  9  tangleCalm  src/calm.ts:1\n  9  tangleHot  src/hot.ts:1",
    );
    expect(text).not.toContain("README");
  });

  it("limits to one language and counts only that language's files", async () => {
    const box = repo();
    const answer = await app(box.dir, box.data).query({ view: "complexity", language: "py" });
    expect(answer.files).toBe(1);
    expect(answer.text).toContain("old  lib/old.py:1");
    expect(answer.text).not.toContain("tangle");
  });

  it("ranks by complexity alone without git history, and says so", async () => {
    const box = workspace({
      "a.go": "package a\nfunc A(x int) int {\n\tif x > 1 {\n\t\treturn 1\n\t}\n\treturn 0\n}\n",
    });
    const { text } = await app(box.dir, box.data).query({ view: "hotspots" });
    expect(text).toContain("No git history here");
    expect(text).toContain("Most complex files");
    expect(text).toMatch(/score 2 {2}complexity 2 .*a\.go/u);
  });

  it("refuses unknown files with suggestions, bad arguments and a turned-off plugin", async () => {
    const box = repo();
    const test = app(box.dir, box.data);
    await expect(test.query({ file: "src/zzz.ts" })).rejects.toThrow(Refusal);
    await expect(test.query({ file: "hot" })).rejects.toThrow(/Did you mean: src\/hot\.ts/u);
    await expect(test.query({ view: "pie" })).rejects.toThrow(/Invalid view/u);
    await expect(test.query({ language: "cobol" })).rejects.toThrow(/Invalid language/u);
    await expect(test.query({ days: 0 })).rejects.toThrow(/1 to 3650/u);
    await expect(test.query({ limit: 999 })).rejects.toThrow(/1 to 100/u);
    await expect(test.query({ extra: 1 })).rejects.toThrow(/Invalid input/u);
    test.set({ enabled: false });
    await expect(test.query({})).rejects.toThrow(/turned off/u);
  });

  it("follows the settings: windows, bases and thresholds change the answer", async () => {
    const box = repo();
    const test = app(box.dir, box.data, { churn: "lines" });
    const lines = (await test.query({ view: "hotspots" })).text.split("\n");
    expect(lines.find((line) => line.endsWith("src/hot.ts"))).toMatch(/score \d+ /u);
    test.set({ complexity: "total" });
    expect((await test.query({ view: "hotspots" })).text).toContain("summed functions");
    test.set({ languages: ["py"], topRows: 1 });
    expect((await test.query({})).files).toBe(1);
    test.set({ exclude: ["**/src/**"] });
    expect((await test.query({})).files).toBe(1);
  });
});
