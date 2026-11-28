import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, flat, project } from "./helpers.ts";

afterEach(cleanup);

const FILES = {
  "src/a.ts": "// TODO: wire the cache\n// FIXME: crashes on empty input\n",
  "src/b.ts": "// TODO: rename this\n// HACK: parser workaround\n// NOTE: keep in sync\n",
  "lib/c.py": "# TODO: port to async\n",
};
const REPO = { date: "2026-03-01T00:00:00Z" };

describe("/todos-code", () => {
  it("groups by tag with counts, then by file when the setting says so", async () => {
    const run = app(project(FILES));
    await run.command();
    expect(run.groups()).toEqual(["TODO (3)", "FIXME (1)", "HACK (1)", "NOTE (1)"]);
    expect(run.texts().find((text) => text.startsWith("lib/c.py:1"))).toContain("port to async");
    run.nextConfig({ groupBy: "file" });
    await run.press("refresh");
    expect(run.groups()).toEqual(["lib/c.py (1)", "src/a.ts (2)", "src/b.ts (3)"]);
    expect(run.texts().find((text) => text.startsWith("L2 FIXME"))).toContain("crashes on empty");
  });

  it("filters by tag choice and by typed text, and /todos-code text starts filtered", async () => {
    const run = app(project(FILES));
    await run.command();
    await run.pick("FIXME");
    expect(run.groups()).toEqual(["FIXME (1)"]);
    await run.pick("all");
    await run.type("rename");
    expect(run.texts()).toContain("1 marker in 1 file");
    await run.type("zzz");
    expect(run.texts()).toContain("No marker matches the filter.");
    await run.command("parser");
    expect(run.groups()).toEqual(["HACK (1)"]);
  });

  it("pages the list by itemsShown", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 7 }, (_, n) => [`f${n}.ts`, `// TODO item ${n}\n`]),
    );
    const run = app(project(files), { itemsShown: 3 });
    await run.command();
    expect(run.texts()).toContain("7 markers in 7 files, showing 1-3");
    await run.press("next");
    expect(run.texts()).toContain("7 markers in 7 files, showing 4-6");
    await run.press("next");
    await run.press("next");
    // The offset stops on the last page.
    expect(run.texts()).toContain("7 markers in 7 files, showing 7-7");
    expect(run.buttons().map((button) => button.nodeId)).not.toContain("next");
    await run.press("prev");
    expect(run.texts()).toContain("7 markers in 7 files, showing 4-6");
  });

  it("opens a marker in the editor at its line", async () => {
    const run = app(project(FILES));
    await run.command();
    await run.press("open:src/a.ts:2");
    expect(run.effects.findLast((effect) => effect.kind === "workspace.open")).toMatchObject({
      kind: "workspace.open",
      path: "src/a.ts",
      line: 2,
    });
    expect(run.texts()).toContain("Opened src/a.ts:2 in the editor.");
    await run.press("open:src/a.ts:99");
    expect(run.texts()).toContain("That marker moved: press Rescan.");
  });

  it("offers a fix button whose prepared prompt follows the setting", async () => {
    const run = app(project(FILES));
    await run.command();
    const fix = (line: string) =>
      run
        .buttons()
        .find(
          (button) => button.nodeId.startsWith(`client:insert:`) && button.nodeId.includes(line),
        );
    expect(fix("crashes on empty")?.nodeId).toBe(
      "client:insert:Fix the FIXME in src/a.ts at line 2: crashes on empty input",
    );
    run.nextConfig({ fixPrompt: "Resolve {file}:{line} ({tag}) — {text}", fixLabel: "Fix it" });
    await run.press("refresh");
    expect(fix("crashes on empty")?.nodeId).toBe(
      "client:insert:Resolve src/a.ts:2 (FIXME) — crashes on empty input",
    );
    expect(fix("crashes on empty")?.label).toBe("Fix it");
  });

  it("keeps a long marker's fix prompt inside a node id", async () => {
    const run = app(project({ "a.ts": `// TODO ${"word ".repeat(80)}\n` }));
    await run.command();
    const id = run.buttons().find((button) => button.nodeId.startsWith("client:insert:"))?.nodeId;
    expect(Buffer.byteLength(id ?? "")).toBeLessThanOrEqual(240);
    expect(id).toContain("Fix the TODO in a.ts at line 1: word word");
  });

  it("shows age and author from git blame, hidden by the settings", async () => {
    const run = app(project({ "a.ts": "// TODO: old\n" }, REPO));
    await run.command();
    expect(run.texts().find((text) => text.startsWith("a.ts:1"))).toBe(
      "a.ts:1  old  ·  3 mo · Ada",
    );
    run.nextConfig({ showAuthor: false });
    await run.press("refresh");
    expect(run.texts().find((text) => text.startsWith("a.ts:1"))).toBe("a.ts:1  old  ·  3 mo");
    run.nextConfig({ blame: false });
    await run.press("refresh");
    expect(run.texts().find((text) => text.startsWith("a.ts:1"))).toBe("a.ts:1  old");
  });

  it("sorts oldest first by age", async () => {
    const root = project({ "a.ts": "// TODO: older\n" }, REPO);
    const run = app(root, { sort: "age", groupBy: "file" });
    await run.command();
    expect(run.texts().find((text) => text.startsWith("L1"))).toContain("older");
  });

  it("explains an empty workspace and a disabled plugin", async () => {
    const run = app(project({ "a.ts": "export {};\n" }));
    await run.command();
    expect(run.texts()).toContain("No markers in 1 file.");
    run.nextConfig({ enabled: false });
    await expect(run.command()).rejects.toThrow(/turned off/u);
  });

  it("draws the tag counts as toned badges", async () => {
    const run = app(project(FILES));
    await run.command();
    const badges = flat(run.panel()).find((node) => node.kind === "badges");
    expect(badges?.kind === "badges" && badges.items).toContainEqual({
      label: "FIXME 1",
      tone: "danger",
    });
    run.nextConfig({ tagTones: { FIXME: "success" } });
    await run.press("refresh");
    const next = flat(run.panel()).find((node) => node.kind === "badges");
    expect(next?.kind === "badges" && next.items).toContainEqual({
      label: "FIXME 1",
      tone: "success",
    });
  });
});
