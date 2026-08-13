import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import { type RenderContext, visibleWidth } from "@synthryn/sypi-tui";
import {
  cdBoardLegend,
  createDirectoryPicker,
  readDirectory,
  registerCd,
  resolveDirectory,
  type DirectoryEntry,
} from "./src/index.ts";

afterEach(cleanupActiveHarnesses);

describe("sypi-cd", () => {
  it("changes to a relative directory through the command loop", async () => {
    const harness = createHarness();
    const target = join(harness.cwd, "next project");
    mkdirSync(target);
    await harness.load(registerCd);

    await harness.runCommand("cd", "next project");

    expect(harness.cwd).toBe(target);
    expect(harness.notifications).toEqual([{ message: `cd: changed to ${target}`, level: "info" }]);
  });

  it("prompts for a directory when invoked without arguments", async () => {
    const harness = createHarness();
    const target = join(harness.cwd, "prompted");
    mkdirSync(target);
    harness.queueCustom(target);
    await harness.load(registerCd);

    await harness.runCommand("cd");

    expect(harness.cwd).toBe(target);
    expect(harness.boardFrames).toEqual([
      { size: undefined, title: "cd", legend: [cdBoardLegend(80)] },
    ]);
  });

  it("renders a tree and can open the highlighted directory", async () => {
    const harness = createHarness();
    const child = join(harness.cwd, "child");
    const treeEntries: readonly DirectoryEntry[] = [
      { name: "child", path: child, kind: "directory" },
      { name: "notes.txt", path: join(harness.cwd, "notes.txt"), kind: "file" },
    ];
    const renders: string[] = [];
    const component = createDirectoryPicker({
      initialDirectory: harness.cwd,
      done: (directory) => {
        if (directory !== undefined) renders.push(`selected:${directory}`);
      },
      host: {
        fg: (_color, text) => text,
        requestRender: () => {},
      },
      listDirectory: async (directory) => (directory === harness.cwd ? treeEntries : []),
      listTheme: {
        selectedPrefix: (text) => text,
        selectedText: (text) => text,
        description: (text) => text,
        scrollInfo: (text) => text,
        noMatch: (text) => text,
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(component.render(80).join("\n")).toContain("child/");
    expect(component.render(80).join("\n")).toContain("notes.txt");
    expect(component.render(20).every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(cdBoardLegend(20)).toContain("esc");

    const regionIds: string[] = [];
    const context: RenderContext = {
      publish: (region): void => {
        regionIds.push(region.id);
      },
      offset: (): RenderContext => context,
    };
    component.render(80, context);
    expect(regionIds).toContain("select-item-0");

    component.handleInput?.("l");
    await Promise.resolve();
    await Promise.resolve();
    component.handleInput?.("c");

    expect(renders).toEqual([`selected:${child}`]);
    component.dispose?.();
  });

  it("lists directories before files and keeps tree names readable", async () => {
    const harness = createHarness();
    mkdirSync(join(harness.cwd, "z-folder"));
    mkdirSync(join(harness.cwd, "a-folder"));
    writeFileSync(join(harness.cwd, "a-file.txt"), "file\n");

    await expect(readDirectory(harness.cwd)).resolves.toEqual([
      { name: "a-folder", path: join(harness.cwd, "a-folder"), kind: "directory" },
      { name: "z-folder", path: join(harness.cwd, "z-folder"), kind: "directory" },
      { name: "a-file.txt", path: join(harness.cwd, "a-file.txt"), kind: "file" },
    ]);
  });

  it("keeps the current directory when the target is missing", async () => {
    const harness = createHarness();
    const original = harness.cwd;
    await harness.load(registerCd);

    await harness.runCommand("cd", "missing");

    expect(harness.cwd).toBe(original);
    expect(harness.notifications).toHaveLength(1);
    expect(harness.notifications[0]).toMatchObject({ level: "warning" });
    expect(harness.notifications[0]?.message).toContain("cd:");
    expect(harness.notifications[0]?.message).toContain("missing");
  });

  it("rejects files without changing the session", async () => {
    const harness = createHarness();
    const file = join(harness.cwd, "notes.txt");
    writeFileSync(file, "notes\n");
    await harness.load(registerCd);

    await harness.runCommand("cd", file);

    expect(harness.notifications).toEqual([
      { message: `cd: not a directory: ${file}`, level: "warning" },
    ]);
  });

  it("reports bare non-interactive use without opening input", async () => {
    const harness = createHarness();
    harness.hasUI = false;
    await harness.load(registerCd);

    await harness.runCommand("cd");

    expect(harness.notifications).toEqual([
      { message: "cd: usage /cd <directory>", level: "warning" },
    ]);
  });

  it("resolves quoted paths and home-relative paths", () => {
    expect(resolveDirectory('"folder with spaces"', "/workspace", "/users/test")).toBe(
      join("/workspace", "folder with spaces"),
    );
    expect(resolveDirectory("~/project", "/workspace", "/users/test")).toBe(
      join("/users/test", "project"),
    );
  });
});
