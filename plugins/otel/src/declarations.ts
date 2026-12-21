import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverPhase } from "@synthryn/sypi/sdk/hooks";
import { IDLE } from "./panel.ts";

export const COMMAND = "otel";
export const VIEW = "otel";
export const VIEW_CONTRIBUTION = "otel-view";
export const ACTION = { id: "otel-action", inputContract: "json-v1", outputContract: "json-v1" };
export const OBSERVER = {
  id: "otel-observer",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
/** Every event the plugin turns into spans or counters; one observer registration each. */
export const PHASES = [
  "run.started",
  "model.requested",
  "model.completed",
  "model.usage",
  "tool.finished",
  "approval.waiting",
  "approval.resolved",
  "compaction.waiting",
  "child.finished",
  "child.failed",
  "run.settled",
] as const satisfies readonly PluginObserverPhase[];

export const observerId = (phase: (typeof PHASES)[number]) => `otel-${phase}`;

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description:
      "OpenTelemetry export: the collector, the queue and the last export; Test connection",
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
      nodeId: "otel",
      label: "OpenTelemetry",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "test", label: "Test connection" },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
  ...PHASES.map((phase) => ({
    kind: "observer" as const,
    contributionId: observerId(phase),
    phase,
    handler: OBSERVER,
  })),
];
