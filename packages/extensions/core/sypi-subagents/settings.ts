import {
  normalizeSubagentSettings,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type SubagentSettings,
} from "@synthryn/sypi-coding-agent/extension-api";

const SETTINGS_BLOCK = "subagents";

type SettingsRegistrationHost = Pick<
  ExtensionAPI,
  "readRegistrationScopedSettings" | "registerSettingsRow"
>;

function currentSettings(api: SettingsRegistrationHost): SubagentSettings {
  return normalizeSubagentSettings(api.readRegistrationScopedSettings(SETTINGS_BLOCK));
}

function seconds(value: number): string {
  if (value % 60_000 === 0) return `${value / 60_000}m`;
  return `${value / 1_000}s`;
}

function durationChoices(current: number, values: readonly number[]): string[] {
  return [...new Set([...values, current])].map(seconds);
}

function update(ctx: ExtensionCommandContext, key: string, value: unknown): void {
  ctx.updateScopedSettings(SETTINGS_BLOCK, (current) => ({ ...current, [key]: value }));
}

function numberValue(value: string, minimum: number, maximum: number): number | undefined {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : undefined;
}

function durationValue(value: string): number | undefined {
  const match = /^(\d+)(s|m)$/u.exec(value.trim());
  if (match === null) return undefined;
  const amount = Number(match[1]);
  return match[2] === "m" ? amount * 60_000 : amount * 1_000;
}

/** Register the subagent orchestration controls in Settings → Agent. */
export function registerSubagentSettings(api: SettingsRegistrationHost): void {
  if (typeof api.registerSettingsRow !== "function") return;
  const initial = currentSettings(api);
  api.registerSettingsRow({
    id: "extension-subagents-max-concurrent",
    tab: "profiles",
    group: "orchestration",
    label: "max active agents",
    description: "maximum running or approval-blocked children at once",
    currentValue: () => String(currentSettings(api).maxConcurrent),
    values: [...new Set([1, 2, 4, 8, 12, 16, 24, 32, initial.maxConcurrent].map(String))],
    change: (value, ctx): void => {
      const next = numberValue(value, 1, 32);
      if (next !== undefined) update(ctx, "maxConcurrent", next);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-default-worktree",
    tab: "profiles",
    group: "orchestration",
    label: "default workspace",
    description: "where a spawn runs when the tool omits worktree",
    currentValue: () => (currentSettings(api).defaultWorktree ? "isolated worktree" : "in place"),
    values: ["in place", "isolated worktree"],
    change: (value, ctx): void => {
      if (value === "in place") update(ctx, "defaultWorktree", false);
      if (value === "isolated worktree") update(ctx, "defaultWorktree", true);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-shutdown-grace",
    tab: "profiles",
    group: "lifecycle",
    label: "shutdown grace",
    description: "time a child has to report after session shutdown requests",
    currentValue: () => seconds(currentSettings(api).shutdownWaitMs),
    values: durationChoices(initial.shutdownWaitMs, [1_000, 5_000, 10_000, 30_000, 60_000]),
    change: (value, ctx): void => {
      const next = durationValue(value);
      if (next !== undefined && next >= 1_000 && next <= 60_000)
        update(ctx, "shutdownWaitMs", next);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-wait-timeout",
    tab: "profiles",
    group: "lifecycle",
    label: "wait timeout",
    description: "default and maximum time for agent wait operations",
    currentValue: () => seconds(currentSettings(api).waitTimeoutMs),
    values: durationChoices(
      initial.waitTimeoutMs,
      [60_000, 300_000, 600_000, 1_800_000, 3_600_000],
    ),
    change: (value, ctx): void => {
      const next = durationValue(value);
      if (next !== undefined && next >= 5_000 && next <= 3_600_000)
        update(ctx, "waitTimeoutMs", next);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-monitor-refresh",
    tab: "profiles",
    group: "monitor",
    label: "monitor refresh",
    description: "how often the live subagent board asks the terminal to repaint",
    currentValue: () => `${currentSettings(api).monitorRefreshMs}ms`,
    values: [
      ...new Set([250, 500, 1_000, 2_000, initial.monitorRefreshMs].map((value) => `${value}ms`)),
    ],
    change: (value, ctx): void => {
      const match = /^(\d+)ms$/u.exec(value);
      const next = match === null ? undefined : numberValue(match[1] ?? "", 100, 5_000);
      if (next !== undefined) update(ctx, "monitorRefreshMs", next);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-cancelled-worktrees",
    tab: "profiles",
    group: "safety",
    label: "cancelled worktrees",
    description: "discard cancelled isolated edits or preserve them for review",
    currentValue: () => (currentSettings(api).preserveCancelledWorktrees ? "preserve" : "discard"),
    values: ["discard", "preserve"],
    change: (value, ctx): void => {
      if (value === "discard") update(ctx, "preserveCancelledWorktrees", false);
      if (value === "preserve") update(ctx, "preserveCancelledWorktrees", true);
    },
  });
  api.registerSettingsRow({
    id: "extension-subagents-activity-tail",
    tab: "profiles",
    group: "monitor",
    label: "activity history",
    description: "number of recent activity lines retained per child",
    currentValue: () => String(currentSettings(api).activityTailLines),
    values: [...new Set([8, 20, 40, 80, 160, 200, initial.activityTailLines].map(String))],
    change: (value, ctx): void => {
      const next = numberValue(value, 8, 200);
      if (next !== undefined) update(ctx, "activityTailLines", next);
    },
  });
}
