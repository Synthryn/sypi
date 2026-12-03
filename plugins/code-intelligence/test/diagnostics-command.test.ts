import { expect, it } from "vitest";
import { EditedFiles } from "../src/check.ts";
import {
  DiagnosticsCommand,
  diagnosticsChildren,
  parseArguments,
} from "../src/diagnostics-command.ts";
import { DEFAULT_LIMITS } from "../src/limits.ts";

it("reads files and the familiar flags, and refuses what it cannot honour", () => {
  expect(parseArguments("src/a.ts -a src/b.ts")).toEqual({
    files: ["src/a.ts", "src/b.ts"],
    severity: "all",
    onlyNew: false,
  });
  expect(parseArguments("--new src/a.ts")).toMatchObject({ onlyNew: true, severity: "error" });
  expect(parseArguments(undefined)).toEqual({ files: [], severity: "error", onlyNew: false });
  expect(parseArguments("--verbose")).toContain("Unknown option --verbose");
  expect(parseArguments("--new")).toContain("name the files");
});

it("draws one section per file with a row per finding", () => {
  const nodes = diagnosticsChildren({
    summary: "2 errors in 2 files",
    truncated: false,
    rows: [
      ["a.ts", "3", "✗ error", "TS1  one\ntwo"],
      ["", "9", "✗ error", "TS2 · odd"],
      ["b.ts", "1", "✗ error", "TS3 x"],
    ],
  });
  expect(nodes[0]).toMatchObject({ text: "2 errors in 2 files" });
  expect(nodes.slice(1)).toMatchObject([
    {
      label: "a.ts",
      children: [{ text: "3  ✗ error  TS1 one two" }, { text: "9  ✗ error  TS2 – odd" }],
    },
    { label: "b.ts", children: [{ text: "1  ✗ error  TS3 x" }] },
  ]);
});

it("checks the named files and publishes the result as a panel", async () => {
  const published: {
    expectedRevision: string;
    delivery: { view: { root: { children: unknown[] } } };
  }[] = [];
  const request = ((method: string, params: { effect?: (typeof published)[number] }) => {
    if (method === "host.effect.admit") {
      if (params.effect) published.push(params.effect);
      return Promise.resolve({ actionId: "a", actionRevision: "1", remainingMs: 100 });
    }
    return Promise.resolve({ status: "completed", value: { revision: "r1" } });
  }) as never;
  const backend = {
    workspace: "/w",
    invoke: () =>
      Promise.resolve({
        items: [
          { range: { start: { line: 0 } }, code: "X", severity: 1, message: "bad" },
          { range: { start: { line: 1 } }, code: "Y", severity: 2, message: "meh" },
        ],
      }),
  };
  const command = new DiagnosticsCommand(
    { instanceId: "i", generation: 1, package: { id: "p" } } as never,
    request,
    { registrationId: "reg", revision: "r0" },
    backend,
    new EditedFiles(),
  );
  const scope = { operationId: "o", runId: "r", sessionId: "s" } as never;
  const signal = new AbortController().signal;
  await command.run("occ", scope, { arguments: { text: "src/a.ts" } }, signal, DEFAULT_LIMITS);
  await command.run(
    "occ",
    scope,
    { arguments: { text: "src/a.ts --all" } },
    signal,
    DEFAULT_LIMITS,
  );
  const rows = (at: number) =>
    JSON.stringify(published[at]?.delivery.view.root.children).match(/ error|warning/gu);
  // Errors only by default; --all adds the warning; the second publish builds on the first's revision.
  expect(rows(0)).toEqual([" error", " error"]);
  expect(JSON.stringify(published[1])).toContain("warning");
  expect(published[1]?.expectedRevision).toBe("r1");
});
