import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "code-tour";
export const IDLE =
  "Use /tour-code to list the guided tours of this codebase, /tour-code <name> to play one, or /tour-code new <topic> to have the agent write one.";
export const ACTION = {
  id: "code-tour-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "tour-code";
export const WRITE_TOOL = "code_tour_write";
export const root = {
  kind: "group" as const,
  nodeId: "code-tour",
  label: "Code tour",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "run", label: "Refresh" },
  ],
};

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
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
    contributionId: "code-tour-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
