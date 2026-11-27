import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("planMode", "Plugins", "Plan mode", {
  chipPlanning: [
    "Chip while planning",
    "Plan mode",
    "Status-line text while the agent researches and drafts a plan; empty hides it.",
  ],
  chipReview: [
    "Chip while a plan waits",
    "Plan mode · your call",
    "Status-line text while a submitted plan waits for you to approve, revise or cancel; empty hides it.",
  ],
  chipApproved: [
    "Chip once approved",
    "",
    "Status-line text after a plan is approved and until it is cleared; empty shows nothing.",
  ],
  approvedMessage: [
    "Message on approval",
    "The plan is approved. Seed the todo list from its steps, then carry it out.",
    "Sent to the agent when you approve a plan; empty sends nothing and leaves the next message to you.",
  ],
  revisedMessage: [
    "Message on revise",
    "Revise the plan as I asked, then submit it again.",
    "Sent to the agent when you send a plan back with Revise; empty sends nothing.",
  ],
});

export const planModeEnabled = boolSetting({
  id: "planMode.enabled",
  default: true,
  description: "Show the plan-mode chip and send the follow-up messages when plan mode changes.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Plan mode surface" },
});
export const planModeSendObjective = boolSetting({
  id: "planMode.sendObjective",
  default: true,
  description:
    "Send what follows /plan (for example `/plan fix the login bug`) to the agent as your message.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Send the /plan task" },
});
export const planModeSettleMs = intSetting({
  id: "planMode.settleMs",
  default: 1500,
  min: 0,
  max: 60_000,
  description:
    "Milliseconds after opening a session during which its plan mode is only shown, never acted on, so a plan found there is not taken for a new one.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Quiet time after opening a session" },
});

export const PLAN_MODE_SETTINGS = [
  ...labels.list,
  planModeEnabled,
  planModeSendObjective,
  planModeSettleMs,
] as const;

export interface PlanModeConfig {
  readonly chipPlanning: string;
  readonly chipReview: string;
  readonly chipApproved: string;
  readonly approvedMessage: string;
  readonly revisedMessage: string;
  readonly enabled: boolean;
  readonly sendObjective: boolean;
  readonly settleMs: number;
}

export function planModeConfig(get: <T>(definition: SettingDefinition<T>) => T): PlanModeConfig {
  return {
    ...labels.read(get),
    enabled: get(planModeEnabled),
    sendObjective: get(planModeSendObjective),
    settleMs: get(planModeSettleMs),
  };
}
