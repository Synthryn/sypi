import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffortPreferences, isThinkingLevel, THINKING_LEVELS } from "../src/core/effort.ts";
import { setActiveProfile } from "../src/core/profile.ts";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "sypi-effort-"));
  agentDir = join(root, "state");
  cwd = join(root, "project");
  mkdirSync(join(agentDir, "profiles"), { recursive: true });
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(agentDir, "profiles", "personal.json"), '{"effort":"medium"}\n');
  writeFileSync(join(agentDir, "profiles", "work.json"), '{"effort":"high"}\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function preferences(projectTrusted = false): EffortPreferences {
  return new EffortPreferences({ cwd, agentDir, projectTrusted });
}

function pin(name: string): void {
  mkdirSync(join(cwd, ".sypi"), { recursive: true });
  writeFileSync(join(cwd, ".sypi", "profile"), `${name}\n`);
}

describe("EffortPreferences", () => {
  it("accepts exactly supported thinking levels", () => {
    expect(THINKING_LEVELS).toHaveLength(7);
    expect(isThinkingLevel("max")).toBe(true);
    expect(isThinkingLevel("invalid")).toBe(false);
    expect(isThinkingLevel(1)).toBe(false);
  });

  it("does not create preference state until a choice is saved", () => {
    const preference = preferences();
    expect(existsSync(preference.path)).toBe(false);
    expect(preference.resolve()).toBe("medium");
    expect(existsSync(preference.path)).toBe(false);
  });

  it("uses saved profile state before declared default without affecting another profile", () => {
    const global = preferences();
    expect(global.resolve()).toBe("medium");
    global.write("low");
    expect(global.readStored()).toBe("low");
    expect(global.resolve()).toBe("low");

    pin("work");
    const trusted = preferences(true);
    expect(trusted.readStored()).toBeUndefined();
    expect(trusted.resolve()).toBe("high");
    trusted.write("max");
    expect(trusted.resolve()).toBe("max");
    expect(global.resolve()).toBe("low");
  });

  it("imports the legacy flat map without taking over its file", () => {
    writeFileSync(
      join(agentDir, "effort.json"),
      '{"personal":"low","work":"max","bad":"invalid"}\n',
    );
    const global = preferences();
    expect(global.path).toBe(join(agentDir, "effort-preferences.json"));
    expect(global.resolve()).toBe("low");
    pin("work");
    expect(preferences(true).resolve()).toBe("max");
    expect(readFileSync(join(agentDir, "effort.json"), "utf-8")).toContain('"personal":"low"');
  });

  it("uses an explicit session choice before stored profile effort", () => {
    const preference = preferences();
    preference.write("low");
    expect(preference.resolveFor("max")).toBe("max");
    expect(preference.resolveFor(undefined)).toBe("low");
  });

  it("ignores untrusted project effort and invalid effective defaults", () => {
    pin("work");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(join(cwd, ".sypi", "profile.json"), '{"effort":"max"}\n');
    writeFileSync(join(agentDir, "profiles", "work.json"), '{"effort":"invalid"}\n');

    expect(preferences(false).resolve()).toBe("medium");
    expect(preferences(true).resolve()).toBe("max");
    writeFileSync(join(cwd, ".sypi", "profile.json"), '{"effort":"invalid"}\n');
    expect(preferences(true).resolve()).toBeUndefined();
  });

  it("restores stored preference and follows trust-scoped profile changes", () => {
    const preference = preferences();
    const setThinkingLevel = vi.fn<(level: ThinkingLevel) => void>();
    preference.write("xhigh");
    expect(preference.restore({ setThinkingLevel })).toBe("xhigh");
    expect(setThinkingLevel).toHaveBeenCalledWith("xhigh");

    const stop = preference.onProfileChange({ setThinkingLevel });
    setActiveProfile(agentDir, "work");
    expect(setThinkingLevel).toHaveBeenLastCalledWith("high");
    stop();
    setActiveProfile(agentDir, "personal");
    expect(setThinkingLevel).toHaveBeenCalledTimes(2);
  });
});
