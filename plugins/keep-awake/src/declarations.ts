import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginObserverPhase } from "sypi/sdk/hooks";

export const OBSERVED: readonly PluginObserverPhase[] = [
  "run.started",
  "run.stopped",
  "run.settled",
];

export const declarations: readonly ContributionDescriptor[] = OBSERVED.map((phase) => ({
  kind: "observer",
  contributionId: `keep-awake-${phase}`,
  phase,
  handler: {
    id: "keep-awake-observe",
    inputContract: "observer-v1",
    outputContract: "observed-v1",
  },
}));
