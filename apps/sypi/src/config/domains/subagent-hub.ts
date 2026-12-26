import { boolSetting, textSetting, type ReadSetting } from "../registry.ts";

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
const directSteer = boolSetting({
  id: "subagents.directSteer",
  default: false,
  description:
    "Send what you type in an agent's Steer box straight to that agent, as a message from you that it reads at its next step, instead of asking the main agent to pass it on. It never interrupts a request in progress; a finished agent is revived with its Revive button, not by a message.",
  ui: ui("Hub", "Steer agents directly"),
});
const directSteerLabel = text(
  "directSteerLabel",
  "Steer (to this agent)",
  "Direct steer label",
  "Label of the steering box while subagents.directSteer is on.",
);
const filterHint = text(
  "filterHint",
  "Filter agents",
  "Filter hint",
  "Placeholder of the agents list filter box.",
);
const waitingFormat = text(
  "waitingFormat",
  "{running} running, {waiting} waiting",
  "Waiting format",
  "Line over the agent rows of a task card while tasks wait; {running} and {waiting} are replaced.",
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
  directSteer,
  directSteerLabel,
  filterHint,
  waitingFormat,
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
  readonly directSteer: boolean;
  readonly directSteerLabel: string;
  readonly filterHint: string;
  readonly waitingFormat: string;
  readonly steerLabel: string;
  readonly reviveLabel: string;
  readonly steerHint: string;
  readonly inboxLabel: string;
  readonly steerRequest: string;
}

export function subagentHubConfig(get: ReadSetting): SubagentHubConfig {
  return {
    tree: get(hubTree),
    filter: get(hubFilter),
    inbox: get(hubInbox),
    steering: get(hubSteering),
    directSteer: get(directSteer),
    directSteerLabel: get(directSteerLabel),
    filterHint: get(filterHint),
    waitingFormat: get(waitingFormat),
    steerLabel: get(steerLabel),
    reviveLabel: get(reviveLabel),
    steerHint: get(steerHint),
    inboxLabel: get(inboxLabel),
    steerRequest: get(steerRequest),
  };
}
