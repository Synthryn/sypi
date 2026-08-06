import {
  ICONS,
  type HudState,
  type UsageReading,
} from "../../../core/tui/statusline/controller.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";

/**
 * Representative HUD state for the statusline order editor's preview: every
 * configurable segment carries a plausible value so toggling any one of them
 * changes the rendered lines. The segment-gating flags (tempo/latency/
 * usageLimit/contextMeter/follow/egress + thresholds) come from the LIVE
 * `StatuslineSettings`, matching the real HUD's profile-gated build — the
 * preview shows exactly what the footer would. Elapsed time derives from
 * `now` so the preview stays deterministic per paint.
 */
export function previewHudState(
  profile: string,
  modelName: string | undefined,
  settings: StatuslineSettings,
  order: readonly string[],
  now: number,
): HudState {
  const usage: UsageReading[] = [
    {
      label: "Anthropic",
      icon: ICONS.claude,
      windows: [
        { label: "5h", utilization: 42, resetsAt: now + 45 * 60_000 },
        { label: "7d", utilization: 18 },
      ],
      observedAt: now - 4 * 60_000,
      wasStale: false,
    },
  ];
  return {
    modelName: modelName ?? "no model selected",
    modelIcon: ICONS.claude,
    effort: "medium",
    contextPercent: 42,
    contextWindow: 200_000,
    tokensUp: 12_400,
    tokensDown: 48_100,
    cacheHitPercent: 87,
    costUsd: 1.24,
    tps: 38,
    subagentTps: 12,
    ...(settings.tempo ? { tempo: { ttftMs: 420, tps: 38 } } : {}),
    profile,
    dir: "~/work/sypi",
    branch: "settings-preview",
    unpushed: 2,
    diff: { files: 3, insertions: 24, deletions: 6 },
    sessionStartMs: now - 42 * 60_000,
    ...(settings.latency ? { lastTurnMs: 1_850 } : {}),
    activeAgent: "frontier",
    agentsPill: "2 live",
    usage,
    ...(settings.usageLimit ? { usageLimit: true } : {}),
    ...(settings.follow ? { follow: "src/settings.ts:214" } : {}),
    ...(settings.egress ? { egress: { count: 3, newHost: "api.openai.com" } } : {}),
    ...(settings.contextMeter
      ? { contextMeter: true, contextThresholds: settings.contextThresholds }
      : {}),
    ...(settings.usageThresholdsSet ? { usageThresholds: settings.usageThresholds } : {}),
    order,
  };
}
