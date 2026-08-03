import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { applyCommandRules, type CommandRules } from "../src/index.ts";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

describe("command rule ownership", () => {
  it("keeps command rules in package core without a root re-export", () => {
    expect(existsSync(join(repoRoot, "core/command-rules.ts"))).toBe(false);
    expect(existsSync(join(repoRoot, "packages/coding-agent/src/core/profile.ts"))).toBe(true);

    const rules: CommandRules = {
      hidden: new Set(),
      disabled: new Set(),
      rename: new Map([["settings", "preferences"]]),
      alias: new Map([["config", "preferences"]]),
    };
    expect(
      applyCommandRules([{ name: "settings", invocationName: "settings" }], rules).map(
        (command) => command.invocationName,
      ),
    ).toEqual(["preferences", "config"]);
  });
});
