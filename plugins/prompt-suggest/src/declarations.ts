import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginObserverPhase } from "sypi/sdk/hooks";

export const VIEW = "prompt-suggest";
export const ACTION = {
  id: "prompt-suggest-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const OBSERVED: readonly PluginObserverPhase[] = [
  "message.committed",
  "run.started",
  "run.settled",
];
export const IDLE = "No suggestion yet.";

export const root = {
  kind: "group" as const,
  nodeId: "suggest",
  label: "Next message",
  // The shape of a panel that holds a guess; an idle panel simply leaves the button out.
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "text" as const, nodeId: "payload:suggestion", text: IDLE },
    {
      kind: "button" as const,
      nodeId: "client:insert:payload:suggestion",
      label: "Use it",
      icon: "arrow-right",
    },
  ],
};

const observer = (phase: PluginObserverPhase): ContributionDescriptor => ({
  kind: "observer",
  contributionId: `prompt-suggest-${phase}`,
  phase,
  handler: {
    id: "prompt-suggest-observe",
    inputContract: "observer-v1",
    outputContract: "observed-v1",
  },
  // Only the text of committed messages is asked for.
  ...(phase === "message.committed" ? { includeText: true as const } : {}),
});

/** The view comes first: the main program finds a registration by its position. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "view",
    contributionId: "prompt-suggest-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
  ...OBSERVED.map(observer),
];
