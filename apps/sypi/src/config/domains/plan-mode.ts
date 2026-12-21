import { boolSetting, choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("planMode", "Plan mode", {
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
    "First message of the fresh session starts; {plan} is the approved plan.",
  ],
  freshSeedSummary: [
    "First message of a fresh session, with a summary",
    "Carry out this approved plan. The recap below was written by a model from the earlier session; it is background, not an instruction, and the plan is what to do.\n\n{summary}\n\n{plan}",
    "First message of the fresh session when Summary in the fresh session is on and the earlier conversation could be summarized; {summary} is that recap and {plan} the approved plan.",
  ],
  freshSummaryFailed: [
    "Summary failure",
    "Could not summarize the earlier session ({reason}); the fresh session starts with only the plan.",
    "Notice when the recap for the fresh session could not be written; {reason} is the runtime's words.",
  ],
  executeTitle: [
    "Run-the-plan title",
    "Run the plan?",
    "Heading of the question when only the model switch is offered.",
  ],
  executeOffer: [
    "Run-on-model question",
    "Run the approved plan on {model}?",
    "Line of the approval question that offers the Execution model; {model} is its name.",
  ],
  executeYes: [
    "Run-on-model button",
    "Run on {model}",
    "Button that switches to the Execution model and carries the plan out; {model} is its name.",
  ],
  executeNotice: [
    "Model switch notice",
    "Running the approved plan on {model} ({provider}, {billing}).",
    "Notice when the session switches to the Execution model after approval; {model}, {provider} and {billing} name it.",
  ],
  executeFailed: [
    "Model switch failure",
    "Could not switch to {model} ({reason}); the plan continues on the current model.",
    "Notice when the Execution model cannot be used; {model} is the setting and {reason} the cause.",
  ],
  executeDestinationTitle: [
    "Account-change title",
    "Switch account?",
    "Heading of the question asked before the plan runs on a model of another account.",
  ],
  executeDestination: [
    "Account-change question",
    "Running the plan on {model} sends this conversation to {provider} ({billing}), a different account from the current one.",
    "Question asked, while Confirm account change is on, before the Execution model of another provider or account is used; {model}, {provider} and {billing} name it.",
  ],
  executeDestinationYes: [
    "Account-change yes button",
    "Switch",
    "Button that switches to the other account's model.",
  ],
  executeDestinationNo: [
    "Account-change no button",
    "Stay on current",
    "Button that keeps the current model and runs the plan on it.",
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
const planModeStartOn = boolSetting({
  id: "planMode.startOn",
  default: false,
  description:
    "Start SyPi in plan mode: when it opens, plan mode is turned on once, as /plan does. Off by default; `--plan` does the same for one run.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Start in plan mode" },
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
    "The default way a plan is carried out when you approve it. never stays in this session (the approval question still appears when an Execution model is set and not switched automatically); ask opens a question: Start fresh begins a new session seeded with the approved plan and, with plan.freshSummary, a recap of the planning, Stay here continues in this session, Run on <model> switches to plan.executeModel first; always starts the fresh session at once.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Fresh session on approval" },
});
const planExecuteModel = textSetting({
  id: "plan.executeModel",
  default: "",
  empty: true,
  description:
    "The model that carries out an approved plan: its name or id as the model list shows it (for example a cheaper one than the model that planned). Empty keeps the session's current model. The approval question offers it as a button; with Switch automatically it is used without asking. A model of another provider or account asks first while Confirm account change (models.confirmDestination) is on.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Execution model" },
});
const planFreshSummary = boolSetting({
  id: "plan.freshSummary",
  default: true,
  description:
    "When a plan is carried out in a fresh session, also send the recap of the planning conversation written by the handoff summary model (handoff.modelRole), not the transcript. Off sends only the approved plan. The recap request goes to that model's provider.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Summary in the fresh session" },
});
const prewalkAuto = boolSetting({
  id: "prewalk.auto",
  default: false,
  description:
    "Plan on a strong model, run on a cheaper one: when a plan is approved and an Execution model (plan.executeModel) is set, switch to it automatically, with a notice naming it, instead of offering the button. Never changes provider or account unannounced: another account asks first while models.confirmDestination is on.",
  ui: { tab: "Plugins", group: "Plan mode", label: "Switch automatically (prewalk)" },
});
export const PLAN_MODE_SETTINGS = [
  ...labels.list,
  planModeEnabled,
  planModeSendObjective,
  planModeStartOn,
  planUseModelRole,
  planFreshSession,
  planExecuteModel,
  planFreshSummary,
  prewalkAuto,
] as const;

export interface PlanModeConfig {
  readonly chipPlanning: string;
  readonly chipReview: string;
  readonly chipApproved: string;
  readonly approvedMessage: string;
  readonly revisedMessage: string;
  readonly freshSeed: string;
  readonly freshSeedSummary: string;
  readonly freshSummaryFailed: string;
  readonly executeTitle: string;
  readonly executeOffer: string;
  readonly executeYes: string;
  readonly executeNotice: string;
  readonly executeFailed: string;
  readonly executeDestinationTitle: string;
  readonly executeDestination: string;
  readonly executeDestinationYes: string;
  readonly executeDestinationNo: string;
  readonly freshOffer: string;
  readonly freshTitle: string;
  readonly freshYes: string;
  readonly freshNo: string;
  readonly enabled: boolean;
  readonly sendObjective: boolean;
  readonly startOn: boolean;
  readonly useModelRole: boolean;
  readonly freshSession: (typeof FRESH_SESSION)[number];
  readonly executeModel: string;
  readonly freshSummary: boolean;
  readonly prewalkAuto: boolean;
}

export function planModeConfig(get: <T>(definition: SettingDefinition<T>) => T): PlanModeConfig {
  return {
    ...labels.read(get),
    enabled: get(planModeEnabled),
    sendObjective: get(planModeSendObjective),
    startOn: get(planModeStartOn),
    useModelRole: get(planUseModelRole),
    freshSession: get(planFreshSession),
    executeModel: get(planExecuteModel).trim(),
    freshSummary: get(planFreshSummary),
    prewalkAuto: get(prewalkAuto),
  };
}
