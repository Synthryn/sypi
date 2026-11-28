import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "regex-lab";
export const IDLE =
  "Use /regex <pattern> to build and test a regular expression, or /regex /pattern/flags sample text.";
export const ACTION = {
  id: "regex-lab-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "regex";
export const root = {
  kind: "group" as const,
  nodeId: "regex-lab",
  label: "Regex lab",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "run", label: "Run" },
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
    contributionId: "regex-lab-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
