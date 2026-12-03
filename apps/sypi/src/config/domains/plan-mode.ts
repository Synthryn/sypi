import { boolSetting, choiceSetting, type SettingDefinition } from "../registry.ts";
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
  freshSeed: [
    "First message of a fresh session",
    "Carry out this approved plan. It is the only context carried over from the earlier session.\n\n{plan}",
    "First message of the session /plan-fresh starts; {plan} is the approved plan.",
  ],
  freshOffer: [
    "Fresh-session question",
    "Plan approved. Continue it in a fresh session that holds only this plan?",
    "Question asked after you approve a plan while Fresh session on approval is ask; empty asks nothing.",
  ],
  freshTitle: ["Fresh-session title", "Continue in a fresh session?", "Heading of that question."],
  freshYes: ["Fresh-session yes button", "Start fresh", "Button that starts the fresh session."],
  freshNo: ["Fresh-session no button", "Stay here", "Button that dismisses the question."],
});

const planModeEnabled = boolSetting({
  id: "planMode.enabled",
  default: true,
  description: "Show the plan-mode chip and send the follow-up messages when plan mode changes.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Plan mode surface" },
});
const planModeSendObjective = boolSetting({
  id: "planMode.sendObjective",
  default: true,
  description:
    "Send what follows /plan (for example `/plan fix the login bug`) to the agent as your message.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Send the /plan task" },
});
const planUseModelRole = boolSetting({
  id: "plan.useModelRole",
  default: false,
  description:
    "While plan mode is on, run your messages on the model bound to the Plan role (Models → Roles). With no Plan model bound the session's own model answers.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Use the Plan model role" },
});
const FRESH_SESSION = ["never", "ask", "always"] as const;
const planFreshSession = choiceSetting({
  id: "plan.freshSession",
  default: "never",
  options: FRESH_SESSION,
  description:
    "When you approve a plan: never leaves the session as it is; ask opens a question first: Start fresh begins a new session seeded with only the approved plan, Stay here continues in this session; always starts that new session at once.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Fresh session on approval" },
});
export const PLAN_MODE_SETTINGS = [
  ...labels.list,
  planModeEnabled,
  planModeSendObjective,
  planUseModelRole,
  planFreshSession,
] as const;

export interface PlanModeConfig {
  readonly chipPlanning: string;
  readonly chipReview: string;
  readonly chipApproved: string;
  readonly approvedMessage: string;
  readonly revisedMessage: string;
  readonly freshSeed: string;
  readonly freshOffer: string;
  readonly freshTitle: string;
  readonly freshYes: string;
  readonly freshNo: string;
  readonly enabled: boolean;
  readonly sendObjective: boolean;
  readonly useModelRole: boolean;
  readonly freshSession: (typeof FRESH_SESSION)[number];
}

export function planModeConfig(get: <T>(definition: SettingDefinition<T>) => T): PlanModeConfig {
  return {
    ...labels.read(get),
    enabled: get(planModeEnabled),
    sendObjective: get(planModeSendObjective),
    useModelRole: get(planUseModelRole),
    freshSession: get(planFreshSession),
  };
}
