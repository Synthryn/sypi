import { boolSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Agents", group, label });
const text = (key: string, value: string, label: string, description: string) =>
  textSetting({
    id: `subagents.${key}`,
    default: value,
    description,
    ui: ui("Hub", label),
  });

const hubTree = boolSetting({
  id: "subagents.hubTree",
  default: true,
  description: "List an agent's own helpers indented beneath it in the agents list.",
  ui: ui("Hub", "Show helpers as a tree"),
});
const hubFilter = boolSetting({
  id: "subagents.hubFilter",
  default: true,
  description: "Show a filter box in the agents list (matches name, state and model).",
  ui: ui("Hub", "Filter box"),
});
const hubInbox = boolSetting({
  id: "subagents.hubInbox",
  default: true,
  description:
    "Count the messages other agents left for the session (@agents/inbox) in the agents list; the count clears when the list closes.",
  ui: ui("Hub", "Unread messages"),
});
const hubSteering = boolSetting({
  id: "subagents.hubSteering",
  default: true,
  description:
    "Show a steering box on a running agent's view. What you type is sent to the main agent as a request to pass it on to that agent (needs the model's address writes to be allowed).",
  ui: ui("Hub", "Steering box"),
});
const filterHint = text(
  "filterHint",
  "Filter agents",
  "Filter hint",
  "Placeholder of the agents list filter box.",
);
const steerLabel = text("steerLabel", "Steer", "Steer label", "Label of the steering box.");
const reviveLabel = text(
  "reviveLabel",
  "Revive",
  "Revive label",
  "Label of the button that resumes a stopped or failed agent from its saved transcript (shown while subagents.revive is on).",
);
const steerHint = text(
  "steerHint",
  "Tell this agent something",
  "Steer hint",
  "Placeholder of the steering box.",
);
const inboxLabel = text(
  "inboxLabel",
  "{count} unread",
  "Unread text",
  "Chip in the agents list when messages are waiting; {count} is the number.",
);
const steerRequest = text(
  "steerRequest",
  'Pass this message on to the agent "{name}" by writing it to @agents/{id}, then continue what you were doing. The message:\n{message}',
  "Steer request",
  "What the main agent is asked when you steer an agent; {name}, {id} and {message} are filled in.",
);

export const SUBAGENT_HUB_SETTINGS = [
  hubTree,
  hubFilter,
  hubInbox,
  hubSteering,
  filterHint,
  steerLabel,
  reviveLabel,
  steerHint,
  inboxLabel,
  steerRequest,
] as const;

export interface SubagentHubConfig {
  readonly tree: boolean;
  readonly filter: boolean;
  readonly inbox: boolean;
  readonly steering: boolean;
  readonly filterHint: string;
  readonly steerLabel: string;
  readonly reviveLabel: string;
  readonly steerHint: string;
  readonly inboxLabel: string;
  readonly steerRequest: string;
}

export function subagentHubConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): SubagentHubConfig {
  return {
    tree: get(hubTree),
    filter: get(hubFilter),
    inbox: get(hubInbox),
    steering: get(hubSteering),
    filterHint: get(filterHint),
    steerLabel: get(steerLabel),
    reviveLabel: get(reviveLabel),
    steerHint: get(steerHint),
    inboxLabel: get(inboxLabel),
    steerRequest: get(steerRequest),
  };
}
