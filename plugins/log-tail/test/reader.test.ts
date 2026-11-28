import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

vi.setConfig({ testTimeout: 20000 });
afterEach(cleanup);

it("tail.read reads the latest lines of a workspace log, with a filter and a count, secrets hidden", async () => {
  const found = app(project());
  const all = await found.read({ source: "logs/app.log", lines: 3 });
  expect(all).toMatchObject({
    status: "ok",
    source: "logs/app.log",
    matched: 7,
    truncated: true,
    refused: false,
  });
  expect(all.text.split("\n")).toEqual([
    '2026-11-28T10:01:00Z ERROR charge failed  order=17 reason="card declined"',
    "2026-11-28T10:02:00Z DEBUG cache warm",
    "2026-11-28T10:03:00Z ERROR login failed password=[redacted] for user bob",
  ]);
  const errors = await found.read({ source: "logs/app.log", filter: "error" });
  expect(errors.text.split("\n")).toHaveLength(3);
  expect(errors.summary).toContain('containing "error"');
  expect((await found.read({ source: "logs/app.log", filter: "zzz" })).text).toBe("");
  found.setConfig({ readLines: 2 });
  expect((await found.read({ source: "logs/app.log" })).text.split("\n")).toHaveLength(2);
});

it("tail.read reads a running tail by id, label, file name or by default, with line numbers", async () => {
  const found = app(project());
  expect((await found.read({})).refused).toBe(true);
  await found.command("logs/app.log");
  for (const source of [{}, { source: "t1" }, { source: "app.log" }]) {
    const result = await found.read({ ...source, filter: "charge" });
    expect(result.text).toBe(
      '[5] 2026-11-28T10:01:00Z ERROR charge failed  order=17 reason="card declined"',
    );
    expect(result.source).toBe("t1 app.log");
  }
  found.tails.shutdown();
});

it("tail.read refuses what is not a readable workspace log; the settings widen what may be read", async () => {
  const root = project({ ".env": "KEY=1\n", "notes/readme.md": "hi\n", "outside-link.log": "x\n" });
  const found = app(root);
  mkdirSync(join(root, "../sypi-tail-outside"), { recursive: true });
  writeFileSync(join(root, "../sypi-tail-outside/secret.log"), "ERROR secret\n");
  symlinkSync(join(root, "../sypi-tail-outside/secret.log"), join(root, "logs/link.log"));
  for (const source of [
    ".env",
    "notes/readme.md",
    "../sypi-tail-outside/secret.log",
    "logs/link.log",
    "logs",
    "nope.log",
    "/etc/passwd",
  ]) {
    const result = await found.read({ source });
    expect(result, source).toMatchObject({ status: "refused", refused: true });
  }
  found.setConfig({ readNames: ["*.md"] });
  expect((await found.read({ source: "notes/readme.md" })).text).toBe("hi");
  found.setConfig({ readFolders: ["notes"], readNames: [] });
  expect((await found.read({ source: "notes/readme.md" })).status).toBe("ok");
});

it("outputBytes caps what the model gets, keeping the newest lines", async () => {
  const lines = Array.from(
    { length: 200 },
    (_, at) => `INFO line number ${String(at).padStart(3, "0")}`,
  ).join("\n");
  const found = app(project({ "logs/big.log": `${lines}\n` }), { outputBytes: 1000 });
  const result = await found.read({ source: "logs/big.log", lines: 500 });
  expect(result.text.length).toBeLessThanOrEqual(1000);
  expect(result.text.endsWith("line number 199")).toBe(true);
  expect(result.truncated).toBe(true);
});

it("a plugin that is turned off reads nothing", async () => {
  const result = await app(project(), { enabled: false }).read({ source: "logs/app.log" });
  expect(result.refused).toBe(true);
});
