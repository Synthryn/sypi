import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import {
  confirmSubagentModel,
  isSubagentModelConfirmed,
  readSubagentRosterPrefs,
  resolveSubagentRoleOverrides,
  setSubagentRoleOverride,
  updateSubagentRosterPrefs,
} from "../src/core/subagent-roster-preferences.ts";

describe("subagent roster preferences", () => {
  it("keeps profile updates isolated and atomically persists confirmations", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-roster-prefs-"));
    updateSubagentRosterPrefs("personal", (prefs) => ({ ...prefs, preset: "work" }), agentDir);
    confirmSubagentModel("personal", "anthropic/claude-fable-5", agentDir);
    expect(readSubagentRosterPrefs("personal", agentDir).preset).toBe("work");
    expect(readSubagentRosterPrefs("other", agentDir).preset).toBe("personal");
    expect(isSubagentModelConfirmed("personal", "anthropic/claude-fable-5", agentDir)).toBe(true);
  });

  it("writes a role override without discarding profile fields", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-roster-override-"));
    setSubagentRoleOverride(
      "personal",
      "planner",
      () => ({ model: "openai-codex/gpt-5.6-sol", effort: "high" }),
      agentDir,
    );
    expect(
      resolveSubagentRoleOverrides(
        "personal",
        { auth: { "openai-codex": { type: "api_key", key: "test" } }, now: 0 },
        agentDir,
      ).get("planner"),
    ).toEqual({ model: { provider: "openai-codex", model: "gpt-5.6-sol" }, effort: "high" });
  });
});
