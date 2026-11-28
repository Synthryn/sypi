import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "scratchpad";
export const IDLE = "Use /pad to open your notes.";
export const ACTION = {
  id: "scratchpad-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const root = {
  kind: "group" as const,
  nodeId: "scratchpad",
  label: "Scratchpad",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  ...manifest.commands.map(
    (command, position): ContributionDescriptor => ({
      kind: "command",
      contributionId: command.id,
      name: command.name,
      description: command.description,
      handler: { id: command.id, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position },
    }),
  ),
  {
    kind: "view",
    contributionId: "scratchpad-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
