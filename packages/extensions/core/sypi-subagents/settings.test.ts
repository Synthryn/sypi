import { describe, expect, it } from "vitest";
import type {
  ExtensionAPI,
  SettingsRowRegistration,
} from "@synthryn/sypi-coding-agent/extension-api";

import { registerSubagentSettings } from "./settings.ts";

describe("subagent settings registration", () => {
  it("registers deep orchestration controls in the Agent tab", () => {
    let block: Readonly<Record<string, unknown>> | undefined = {
      maxConcurrent: 12,
      defaultWorktree: true,
      waitTimeoutMs: 300_000,
    };
    const rows: SettingsRowRegistration[] = [];
    const api = {
      readRegistrationScopedSettings: () => block,
      registerSettingsRow: (row: SettingsRowRegistration): void => {
        rows.push(row);
      },
    } satisfies Pick<ExtensionAPI, "readRegistrationScopedSettings" | "registerSettingsRow">;

    registerSubagentSettings(api);

    expect(rows).toHaveLength(7);
    expect(rows.map((row) => row.id)).toEqual([
      "extension-subagents-max-concurrent",
      "extension-subagents-default-worktree",
      "extension-subagents-shutdown-grace",
      "extension-subagents-wait-timeout",
      "extension-subagents-monitor-refresh",
      "extension-subagents-cancelled-worktrees",
      "extension-subagents-activity-tail",
    ]);
    expect(rows.every((row) => row.tab === "profiles")).toBe(true);
    expect(rows.find((row) => row.id.endsWith("max-concurrent"))?.currentValue()).toBe("12");
    expect(rows.find((row) => row.id.endsWith("default-worktree"))?.currentValue()).toBe(
      "isolated worktree",
    );
    expect(rows.find((row) => row.id.endsWith("wait-timeout"))?.currentValue()).toBe("5m");
    block = undefined;
    expect(rows.find((row) => row.id.endsWith("max-concurrent"))?.currentValue()).toBe("8");
  });
});
