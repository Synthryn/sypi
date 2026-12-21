import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../../../../../apps/sypi/src/config/definitions.ts";
import { Settings } from "../../../../../apps/sypi/src/config/settings.ts";
import { homeFolderFeature } from "../../../../../apps/sypi/src/features/home-folder/index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function start(workspace: string) {
  const root = mkdtempSync(join(tmpdir(), "sypi-home-folder-"));
  roots.push(root);
  const config = join(root, "config");
  mkdirSync(config, { recursive: true });
  const file = join(config, "settings.toml");
  const settings = new Settings({ registry: SETTINGS, home: root });
  const exit = vi.fn<() => void>();
  const { question } = homeFolderFeature({ settings, workspace, home: "/home/me", exit });
  return { question, exit, settings, file };
}

describe("starting in the home folder", () => {
  it("asks in the home folder and nowhere else", () => {
    expect(start("/home/me").question.open.get()).toBe(true);
    expect(start("/home/me/project").question.open.get()).toBe(false);
    expect(start("/elsewhere").question.open.get()).toBe(false);
  });

  it("Yes goes on without saving anything, so the next start asks again", () => {
    const { question, exit, file } = start("/home/me");
    question.yes();
    expect(question.open.get()).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    expect(() => readFileSync(file, "utf8")).toThrow(/ENOENT/);
  });

  it("No leaves", () => {
    const { question, exit } = start("/home/me");
    question.no();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("Never ask again goes on and is saved, so the next start does not ask", () => {
    const first = start("/home/me");
    first.question.never();
    expect(first.question.open.get()).toBe(false);
    expect(first.exit).not.toHaveBeenCalled();
    expect(readFileSync(first.file, "utf8")).toContain('homeFolderPrompt = "never"');
  });
});
