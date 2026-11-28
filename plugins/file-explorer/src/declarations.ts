import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "files";
export const IDLE = "Use /files to browse the workspace's files.";
export const ACTION = { id: "files-action", inputContract: "json-v1", outputContract: "json-v1" };
export const COMMAND = "files";
export const HOOKS = ["files-model", "files-tool"];
export const root = {
  kind: "group" as const,
  nodeId: "files",
  label: "Files",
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

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "The workspace's files",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  hook(HOOKS[0] as string, "model.before_request"),
  hook(HOOKS[1] as string, "tool.before_effect"),
  {
    kind: "view",
    contributionId: "files-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
