import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginObserverPhase } from "sypi/sdk/hooks";

/** The words the box completes: your correctly spelt words, and corrections of your typos. */
export const WORDS_VIEW = "spelling-words";
/** The status line segment naming the typos of your last message. */
export const STATUS_VIEW = "spelling-status";
export const OBSERVED: readonly PluginObserverPhase[] = ["message.committed"];

/** The views come first, in this order: the main program finds a registration by its position. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "view",
    contributionId: "spelling-words-view",
    viewId: WORDS_VIEW,
    placement: { surface: "composer-words", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "" },
    root: { kind: "text", nodeId: "text", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "spelling-status-view",
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "" },
    root: { kind: "text", nodeId: "text", text: "" },
    actionHandler: null,
  },
  ...OBSERVED.map(
    (phase): ContributionDescriptor => ({
      kind: "observer",
      contributionId: `spelling-${phase}`,
      phase,
      handler: {
        id: "spelling-observe",
        inputContract: "observer-v1",
        outputContract: "observed-v1",
      },
      includeText: true as const,
    }),
  ),
];
