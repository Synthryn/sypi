import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";

export const VIEW = "experiments";
export const ACTION = {
  id: "experiments-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const HOOK = "experiments-state";
export const COMMAND = "experiments";
export const root = {
  kind: "group" as const,
  nodeId: "experiments",
  label: "Experiments",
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
    description: manifest.commands[0]?.description ?? "Experiment loop",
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
    contributionId: "experiments-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
