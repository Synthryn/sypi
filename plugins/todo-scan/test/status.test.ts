import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  "a.ts": "// TODO: one\n// TODO: two\n// FIXME: three\n",
};

describe("status segment", () => {
  it("shows the count and publishes again only when it changes", async () => {
    const run = app(project(FILES));
    await run.settled();
    expect(run.status()).toEqual({ kind: "text", nodeId: "todos", text: "todos 3" });
    const before = run.effects.length;
    await run.settled();
    expect(run.effects.length).toBe(before);
  });

  it("a message about to go out refreshes the status after edits made between turns", async () => {
    const root = project(FILES);
    const run = app(root, { scanSeconds: 0 });
    await run.message();
    expect(run.status()).toEqual({ kind: "text", nodeId: "todos", text: "todos 3" });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${root}/b.ts`, "// HACK: new\n");
    expect(await run.message()).toEqual({ status: "unchanged" });
    expect(run.status()).toEqual({ kind: "text", nodeId: "todos", text: "todos 4" });
  });

  it("turns warning and danger at the thresholds, as badges", async () => {
    const run = app(project(FILES), { statusWarnAt: 3 });
    await run.settled();
    expect(run.status()).toMatchObject({
      kind: "badges",
      items: [{ label: "todos 3", tone: "warning" }],
    });
    run.nextConfig({ statusWarnAt: 2, statusDangerAt: 3 });
    await run.settled();
    expect(run.status()).toMatchObject({ items: [{ tone: "danger" }] });
  });

  it("lists tags, counts only chosen tags, and hides when off or empty", async () => {
    const run = app(project(FILES), { status: "tags" });
    await run.settled();
    expect(run.status()).toMatchObject({ text: "TODO 2 · FIXME 1" });
    run.nextConfig({ status: "tags", statusTags: ["FIXME"] });
    await run.settled();
    expect(run.status()).toMatchObject({ text: "FIXME 1" });
    run.nextConfig({ status: "off" });
    await run.settled();
    expect(run.status()).toMatchObject({ text: "" });
    run.nextConfig({ statusTags: ["HACK"] });
    await run.settled();
    expect(run.status()).toMatchObject({ text: "" });
  });

  it("redraws an open panel when the code changed", async () => {
    const root = project(FILES);
    const run = app(root, { scanSeconds: 0 });
    await run.command();
    expect(run.groups()).toEqual(["TODO (2)", "FIXME (1)"]);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(`${root}/b.ts`, "// HACK: new\n");
    await run.settled();
    expect(run.groups()).toEqual(["TODO (2)", "FIXME (1)", "HACK (1)"]);
  });
});
