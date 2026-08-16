import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

function currentMinSteps(api: ExtensionAPI): number {
  const value = api.readRegistrationScopedSettings("plan")?.["minSteps"];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 3;
}

/** Register the plan draft threshold in the host Settings workspace. */
export function registerPlanSettings(api: ExtensionAPI): void {
  if (typeof api.registerSettingsRow !== "function") return;
  const initial = currentMinSteps(api);
  api.registerSettingsRow({
    id: "extension-plan-min-steps",
    tab: "tools",
    group: "planning",
    label: "plan draft threshold",
    description: "minimum number of steps that makes a plan useful for multi-step work",
    currentValue: () => String(currentMinSteps(api)),
    values: [...new Set([1, 2, 3, 4, 5, 8, initial].map(String))],
    change: (value, ctx): void => {
      const minSteps = Number(value);
      if (!Number.isInteger(minSteps) || minSteps <= 0) return;
      ctx.updateScopedSettings("plan", (current) => ({ ...current, minSteps }));
    },
  });
}
