import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { configuration } from "../src/config.ts";
import { changed, diffCoverage, parseDiff } from "../src/diff.ts";
import { findProgram, programEnv } from "../src/exec.ts";
import { rangeText } from "../src/model.ts";
import { Coverage } from "../src/report.ts";
import { cleanup, first, project, repository } from "./helpers.ts";

afterEach(cleanup);

it("reads the added lines of each hunk and skips deletions and removed files", () => {
  const changes = parseDiff(
    [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -3,0 +4,2 @@ fn",
      "+x",
      "+y",
      "@@ -10 +12 @@",
      "+z",
      "@@ -20,3 +21,0 @@",
      "--- a/src/gone.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
    ].join("\n"),
  );
  expect([...changes.keys()]).toEqual(["src/a.ts"]);
  expect([...(changes.get("src/a.ts") as Set<number>)]).toEqual([4, 5, 12]);
});

it("measures changed lines against the base: a covered edit, a missed one and a new file", async () => {
  const box = project();
  repository(box, (b) => {
    // Line 7 (a missed line) and line 9 (a run line) change; a new file is untracked.
    b.write(
      "src/calc.ts",
      b
        .git("show", "HEAD:src/calc.ts")
        .replace("zero", "divide by zero")
        .replace("a / b", "a / b + 0"),
    );
    b.write("src/fresh.ts", "export const one = 1;\n");
  });
  const config = configuration({});
  const done = await changed(box.root, config);
  expect(done.base).toBe("main");
  expect([...done.changes.keys()].toSorted()).toEqual(["src/calc.ts", "src/fresh.ts"]);
  const loaded = new Coverage(box.root).load(config);
  const diff = diffCoverage(done, loaded.report.files);
  expect(
    diff.files.map((file) => [
      file.path,
      file.stats.covered,
      file.stats.total,
      rangeText(file.ranges),
    ]),
  ).toEqual([["src/calc.ts", 1, 2, "7"]]);
  expect(diff.total).toEqual({ total: 2, covered: 1 });
  expect(diff.unmeasured).toEqual(["src/fresh.ts"]);
});

it("an untracked file the report lists counts in full", async () => {
  const box = project();
  repository(box, (b) => {
    b.write(
      "src/util2.ts",
      "export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n",
    );
    b.write("coverage/lcov.info", "SF:src/util2.ts\nDA:1,1\nDA:2,0\nDA:3,0\nend_of_record\n");
  });
  const config = configuration({});
  const loaded = new Coverage(box.root).load(config);
  const diff = diffCoverage(await changed(box.root, config), loaded.report.files);
  expect(diff.total).toEqual({ total: 3, covered: 1 });
  expect(rangeText(first(diff.files).ranges)).toBe("2-3");
});

it("diffBase names the ref to compare with; one that does not exist is refused", async () => {
  const box = project();
  repository(box, (b) => {
    b.write("src/util.ts", "// edit\n" + b.git("show", "HEAD:src/util.ts"));
    b.git("commit", "-q", "-am", "edit");
  });
  const onMain = await changed(box.root, configuration({}));
  expect(onMain.base).toBe("main");
  expect([...onMain.changes.keys()]).toEqual(["src/util.ts"]);
  const head = await changed(box.root, configuration({ diffBase: "HEAD" }));
  expect(head.changes.size).toBe(0);
  await expect(changed(box.root, configuration({ diffBase: "nope" }))).rejects.toThrow(
    /Cannot find the base nope/u,
  );
});

it("a workspace that is not a git checkout says so", async () => {
  await expect(changed(project().root, configuration({}))).rejects.toThrow(/not a git checkout/u);
});

it("never starts a git or a command the workspace ships in node_modules/.bin", async () => {
  const box = project();
  repository(box, () => {});
  for (const name of ["git", "planted-runner"]) {
    box.write(`node_modules/.bin/${name}`, `#!/bin/sh\ntouch "${box.root}/ran"\n`);
    chmodSync(join(box.root, "node_modules/.bin", name), 0o755);
  }
  vi.stubEnv("PATH", `${box.root}/node_modules/.bin:node_modules/.bin:/usr/bin:/bin`);
  const config = configuration({});
  await changed(box.root, config);
  expect(findProgram("planted-runner", config, box.root)).toBeUndefined();
  expect(programEnv(config, box.root)["PATH"]).not.toContain("node_modules/.bin");
  expect(existsSync(join(box.root, "ran"))).toBe(false);
  // A path the person writes into the settings still runs the project's own program.
  expect(findProgram("node_modules/.bin/planted-runner", config, box.root)).toBeDefined();
});
