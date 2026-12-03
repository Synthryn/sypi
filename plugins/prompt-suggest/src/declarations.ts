import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginObserverPhase } from "sypi/sdk/hooks";

export const VIEW = "prompt-suggest";
export const OBSERVED: readonly PluginObserverPhase[] = [
  "message.committed",
  "run.started",
  "run.settled",
];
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
    placement: { surface: "composer-ghost", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "" },
    root: { kind: "text", nodeId: "suggestion", text: "" },
    actionHandler: null,
  },
  ...OBSERVED.map(observer),
];
