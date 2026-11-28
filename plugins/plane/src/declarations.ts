import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { STATUS_VIEW } from "./status.ts";

export const VIEW = "plane";
export const IDLE =
  "Use /plane to see your open Plane work items by state; /plane link PROJ-12 links one to this session.";
export const ACTION = { id: "plane-action", inputContract: "json-v1", outputContract: "json-v1" };
export const HOOKS = ["plane-message", "plane-model"];
export const root = {
  kind: "group" as const,
  nodeId: "plane",
  label: "Plane",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

/** The status view is second to last and the panel last: the consumer finds their registrations by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: "plane",
    name: "plane",
    description: manifest.commands[0]?.description ?? "Your open Plane work items",
    handler: { id: "plane", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  {
    kind: "view",
    contributionId: "plane-status-view",
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Plane" },
    root: { kind: "text", nodeId: "linked", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "plane-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
