import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAvailableThemes,
  getAvailableThemesWithPaths,
  setRegisteredThemes,
} from "../src/modes/interactive/theme/theme.ts";

type ThemeFile = {
  name: string;
  vars?: Record<string, string | number>;
  colors: Record<string, string | number>;
};

describe("theme picker", () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), "sypi-theme-picker-"));
    const agentDir = join(tempRoot, "agent");
    vi.stubEnv("SYPI_CODING_AGENT_DIR", agentDir);
    mkdirSync(join(agentDir, "themes"), { recursive: true });
    setRegisteredThemes([]);
  });

  afterEach(() => {
    setRegisteredThemes([]);
    rmSync(tempRoot, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it("uses custom theme content names instead of file names", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;
    const customTheme: ThemeFile = {
      ...darkTheme,
      name: "bar",
    };

    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not stubbed");
    const themePath = join(agentDir, "themes", "foo.json");
    writeFileSync(themePath, JSON.stringify(customTheme, null, 2));

    expect(getAvailableThemes()).toContain("bar");
    expect(getAvailableThemes()).not.toContain("foo");
    expect(getAvailableThemesWithPaths()).toContainEqual({ name: "bar", path: themePath });
    expect(getAvailableThemesWithPaths().some((theme) => theme.name === "foo")).toBe(false);
  });

  it("ships public identities while hiding depth-specific variants", () => {
    const names = getAvailableThemes();
    expect(names).toContain("synthryn");
    expect(names).not.toEqual(
      expect.arrayContaining([
        "synthryn-16",
        "synthryn-256",
        "synthryn-light",
        "synthryn-light-256",
      ]),
    );
  });

  it("hides the retired Synthryn contrast alias from custom themes", () => {
    const darkTheme = JSON.parse(
      readFileSync(new URL("../src/modes/interactive/theme/dark.json", import.meta.url), "utf-8"),
    ) as ThemeFile;
    const agentDir = process.env.SYPI_CODING_AGENT_DIR;
    if (agentDir === undefined) throw new Error("SYPI_CODING_AGENT_DIR not stubbed");
    writeFileSync(
      join(agentDir, "themes", "synthryn-contrast.json"),
      JSON.stringify({ ...darkTheme, name: "synthryn-contrast" }, null, 2),
    );

    expect(getAvailableThemes()).not.toContain("synthryn-contrast");
  });
});
