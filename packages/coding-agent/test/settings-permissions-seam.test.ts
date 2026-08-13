import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_PROFILE, readProfileDocument, writeProfileDocument } from "../src/core/profile.ts";
import { createSettingsPermissionsSeam } from "../src/modes/interactive/components/settings-seams.ts";

function profileFile(agentDir: string, profile: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(agentDir, "profiles", `${profile}.json`), "utf8")) as Record<
    string,
    unknown
  >;
}

describe("settings permissions seam", () => {
  it("writes profile assignments without changing policy rules or sibling fields", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-permission-settings-"));
    const cwd = mkdtempSync(join(tmpdir(), "sypi-permission-project-"));
    const notices: string[] = [];
    const policyChanges: string[] = [];
    let toolRefreshes = 0;
    try {
      writeProfileDocument(agentDir, DEFAULT_PROFILE, {
        description: "keep this",
        permissions: "trusted",
      });
      const seam = createSettingsPermissionsSeam(
        agentDir,
        () => cwd,
        () => false,
        (message) => notices.push(message),
        () => ["read", "bash", "read"],
        (reason) => policyChanges.push(reason),
        () => {
          toolRefreshes += 1;
        },
      );

      expect(seam.snapshot()).toMatchObject({
        profile: DEFAULT_PROFILE,
        profileSource: "global selection",
        ruleset: "trusted",
        rulesetSource: "profile",
        agentToolsSource: "session default",
        subagentToolsSource: "role defaults",
      });
      expect(seam.knownTools()).toEqual(["bash", "read"]);

      seam.addRule("trusted", { action: "deny", path: "**/.env" });
      seam.setRuleset("focused");
      seam.setAgentTools(["read", "bash", "read"]);
      seam.setSubagentTools(["read"]);

      expect(seam.rules("trusted")).toEqual([{ action: "deny", path: "**/.env" }]);
      expect(profileFile(agentDir, DEFAULT_PROFILE)).toEqual({
        description: "keep this",
        permissions: "focused",
        tools: ["read", "bash"],
        subagentTools: ["read"],
      });
      expect(toolRefreshes).toBe(1);
      expect(policyChanges).toEqual([
        "a permission rule was added",
        "the active profile permission policy changed",
      ]);

      seam.setSubagentTools(undefined);
      expect(readProfileDocument(agentDir, DEFAULT_PROFILE)).not.toHaveProperty("subagentTools");
      expect(notices).toContain("permission: subagent tools now use role defaults");
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("shows trusted project ownership and refuses hidden global writes", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-permission-pinned-settings-"));
    const cwd = mkdtempSync(join(tmpdir(), "sypi-permission-pinned-project-"));
    const notices: string[] = [];
    try {
      writeProfileDocument(agentDir, "work", {
        description: "global work",
        permissions: "trusted",
        tools: ["read", "bash"],
        subagentTools: ["read", "bash"],
      });
      mkdirSync(join(cwd, ".sypi"), { recursive: true });
      writeFileSync(join(cwd, ".sypi", "profile"), "work\n");
      writeFileSync(
        join(cwd, ".sypi", "profile.json"),
        `${JSON.stringify({ permissions: "locked", subagentTools: ["read"] }, undefined, 2)}\n`,
      );
      const seam = createSettingsPermissionsSeam(
        agentDir,
        () => cwd,
        () => true,
        (message) => notices.push(message),
      );

      expect(seam.snapshot()).toMatchObject({
        profile: "work",
        profileSource: "project pin",
        ruleset: "locked",
        rulesetSource: "project override",
        rulesetPinnedBy: ".sypi/profile.json",
        agentTools: ["read", "bash"],
        agentToolsSource: "profile",
        subagentTools: ["read"],
        subagentToolsSource: "project override",
        subagentToolsPinnedBy: ".sypi/profile.json",
      });

      seam.setRuleset("focused");
      seam.setSubagentTools([]);
      expect(profileFile(agentDir, "work")).toMatchObject({
        permissions: "trusted",
        subagentTools: ["read", "bash"],
      });
      expect(notices).toEqual([
        "permission: permissions is set by .sypi/profile.json - edit project settings",
        "permission: subagentTools is set by .sypi/profile.json - edit project settings",
      ]);
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
