import { expect, it } from "vitest";
import { setTypescriptFolder, tscExecutable } from "../src/tsc-binary.ts";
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

it("routes the Fix all press to the fleet only when the setting is on", async () => {
  const kinds: string[] = [];
  let confirmed = true;
  const request = ((method: string, params: { instanceId?: string; effect?: { kind: string } }) => {
    if (method === "host.configuration.read")
      return Promise.resolve({ configuration: { diagnosticsFixAll: params.instanceId === "on" } });
    if (method === "host.effect.admit") {
      if (params.effect) kinds.push(params.effect.kind);
      return Promise.resolve({ actionId: "a", actionRevision: "1", remainingMs: 100 });
    }
    if (kinds[kinds.length - 1] === "dialog.ask")
      return Promise.resolve({
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed },
      });
    return Promise.resolve({
      status: "completed",
      value: {
        parentRunId: "r",
        contextRevision: "c",
        roles: [],
        effectiveLimits: { providerRequests: 1, total: 4, active: 1, queued: 0 },
        revision: "r1",
      },
    });
  }) as never;
  const press = async (instanceId: string) => {
    kinds.length = 0;
    const command = new DiagnosticsCommand(
      { instanceId, generation: 1, package: { id: "p" } } as never,
      request,
      { registrationId: "reg", revision: "r0" },
      {
        workspace: "/w",
        invoke: () =>
          Promise.resolve({
            items: [
              {
                uri: "file:///w/a.ts",
                items: [{ range: { start: { line: 0 } }, code: "X", severity: 1, message: "bad" }],
              },
            ],
          }),
      },
      new EditedFiles(),
    );
    return command.action(
      {
        occurrenceId: "occ",
        scope: { operationId: "o", runId: "r", sessionId: "s", profileId: undefined },
        nodeId: "fix-all",
        value: { kind: "press" },
        remainingMs: 1000,
        invocationId: "inv",
      } as never,
      new AbortController().signal,
    );
  };
  expect(JSON.stringify(await press("off"))).toContain("off");
  expect(kinds).not.toContain("child.roles");
  confirmed = false;
  expect(JSON.stringify(await press("on"))).toContain("cancelled");
  expect(kinds).toContain("dialog.ask");
  expect(kinds).not.toContain("child.roles");
  confirmed = true;
  await press("on");
  expect(kinds).toContain("child.roles");
});

it("offers Download TypeScript at the top of the panel only while no compiler is found", async () => {
  const published: string[] = [];
  const request = ((method: string, params: { effect?: unknown }) => {
    if (method === "host.effect.admit") {
      if (params.effect) published.push(JSON.stringify(params.effect));
      return Promise.resolve({ actionId: "a", actionRevision: "1", remainingMs: 100 });
    }
    return Promise.resolve({ status: "completed", value: { revision: "r1" } });
  }) as never;
  setTypescriptFolder("/nowhere");
  let compiler: string | undefined;
  const command = new DiagnosticsCommand(
    { instanceId: "i", generation: 1, package: { id: "p" } } as never,
    request,
    { registrationId: "reg", revision: "r0" },
    { workspace: "/w", invoke: () => Promise.resolve({ items: [] }) },
    new EditedFiles(),
    undefined,
    () => compiler,
  );
  const scope = { operationId: "o", runId: "r", sessionId: "s" } as never;
  const signal = new AbortController().signal;
  await command.run("occ", scope, { arguments: { text: "a.ts" } }, signal, DEFAULT_LIMITS);
  compiler = tscExecutable();
  expect(compiler).toBeDefined();
  await command.run("occ", scope, { arguments: { text: "a.ts" } }, signal, DEFAULT_LIMITS);
  setTypescriptFolder(undefined);
  expect(published[0]).toContain("Download TypeScript");
  expect(published[1]).not.toContain("Download TypeScript");
});
