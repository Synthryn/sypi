import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "research";
export const IDLE =
  "Use /research <question> to arm a deep research; the agent runs it with research.report.";
export const ACTION = {
  id: "research-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const HOOK = "research-arm";
export const COMMAND = "research";
export const TOOL = "research.report";
export const root = {
  kind: "group" as const,
  nodeId: "research",
  label: "Research",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

const hookPhase: PluginTransformInput["phase"] = "model.before_request";

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Deep research",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: hookPhase,
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "view",
    contributionId: "research-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
