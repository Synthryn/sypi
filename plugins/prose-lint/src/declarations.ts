import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "prose-lint";
export const IDLE =
  "Use /prose to check the last reply, /prose file <path> for a workspace file, or /prose <text> for a pasted passage.";
export const ACTION = {
  id: "prose-lint-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "prose";
export const TOOL = "prose_check";
export const root = {
  kind: "group" as const,
  nodeId: "prose-lint",
  label: "Prose check",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "run", label: "Check again" },
  ],
};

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
    contributionId: "prose-lint-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
  {
    kind: "observer",
    contributionId: "message.committed",
    phase: "message.committed",
    handler: { id: "prose-observer", inputContract: "observer-v1", outputContract: "observed-v1" },
    // The committed reply is what /prose checks by default, so this one asks for the text.
    includeText: true,
  },
];
/** Where the view registration sits in `declarations`. */
export const VIEW_AT = manifest.tools.length + manifest.commands.length;
