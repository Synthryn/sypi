import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import { registerCd, resolveDirectory } from "./src/index.ts";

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
    harness.queueInput(target);
    await harness.load(registerCd);

    await harness.runCommand("cd");

    expect(harness.cwd).toBe(target);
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
