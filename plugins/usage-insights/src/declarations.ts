import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverPhase } from "@synthryn/sypi/sdk/hooks";

export const COMMAND = "insights";
export const VIEW = "usage-insights";
export const VIEW_CONTRIBUTION = "usage-insights-view";
export const QUOTA_CONTRIBUTION = "usage-insights-quota-view";
export const IDLE =
  "Use /insights to see your usage: tokens, cost, speed, tools and approvals by day, model and project.";
export const ACTION = {
  id: "usage-insights-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const OBSERVER = {
  id: "usage-insights-observer",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
/** Every event the plugin counts; one observer registration each. */
export const PHASES = [
  "model.requested",
  "model.completed",
  "model.usage",
  "tool.finished",
  "approval.waiting",
  "approval.resolved",
  "compaction.waiting",
  "child.finished",
  "child.failed",
  "run.started",
  "run.settled",
  "run.blocked",
] as const satisfies readonly PluginObserverPhase[];

export const observerId = (phase: (typeof PHASES)[number]) => `insights-${phase}`;

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description:
      "Usage insights: tokens, cost, speed, tools and approvals by day, model and project; export CSV or JSON",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: VIEW_CONTRIBUTION,
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "insights",
      label: "Usage insights",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
  {
    kind: "view",
    contributionId: QUOTA_CONTRIBUTION,
    viewId: "quota",
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Quota" },
    root: { kind: "text", nodeId: "quota", text: "" },
    actionHandler: null,
  },
  ...PHASES.map((phase) => ({
    kind: "observer" as const,
    contributionId: observerId(phase),
    phase,
    handler: OBSERVER,
  })),
];
