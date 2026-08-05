import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createStatuslineLiveHooks } from "../src/core/tui/statusline/controller.ts";

const HERE = new URL(".", import.meta.url);
const STATUSLINE_DIR = new URL("../src/core/tui/statusline/", HERE);
const BUILT_CONTROLLER = fileURLToPath(new URL("../dist/core/tui/statusline/controller.js", HERE));
const STATUSLINE_MODULES = [
  "controller.ts",
  "git-probe.ts",
  "hud-format.ts",
  "hud-layout.ts",
  "hud-render.ts",
  "hud-segments.ts",
  "hud-types.ts",
  "session-entries.ts",
  "startup-header.ts",
  "statusline-settings.ts",
  "statusline-state.ts",
  "tempo-cache.ts",
  "tool-signals.ts",
  "usage.ts",
] as const;

describe("statusline package self-resolution", () => {
  it("loads the source controller without the package export map", () => {
    expect(createStatuslineLiveHooks).toBeTypeOf("function");
    for (const module of STATUSLINE_MODULES) {
      const source = readFileSync(fileURLToPath(new URL(module, STATUSLINE_DIR)), "utf8");
      expect(source, module).not.toContain("@synthryn/sypi-coding-agent/extension-api");
      expect(source, module).not.toContain("@synthryn/sypi-coding-agent/session-usage");
    }
  });

  it("loads the built controller through its local package paths", async () => {
    expect(existsSync(BUILT_CONTROLLER)).toBe(true);
    const built = await import(pathToFileURL(BUILT_CONTROLLER).href);
    expect(built.createStatuslineLiveHooks).toBeTypeOf("function");
  });
});
