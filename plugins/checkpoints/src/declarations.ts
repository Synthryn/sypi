import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";

export const VIEW = "checkpoints";
export const IDLE =
  "Use /rewind to see what the agent changed turn by turn and restore it; /undo reverts the last turn, /redo brings it back.";
export const ACTION = {
  id: "checkpoints-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMANDS = ["rewind", "undo", "redo"] as const;
export const HOOKS = ["checkpoints-message", "checkpoints-model", "checkpoints-tool"];
export const root = {
  kind: "group" as const,
  nodeId: "checkpoints",
  label: "Turns",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

const describe: Record<(typeof COMMANDS)[number], string> = {
  rewind: "See what the agent changed turn by turn; restore a whole turn or single files",
  undo: "Revert the files the agent changed in its last turn",
  redo: "Bring back the turn that /undo reverted",
};
const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

/** The panel is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...COMMANDS.map(
    (name, position): ContributionDescriptor => ({
      kind: "command",
      contributionId: name,
      name,
      description: describe[name],
      handler: { id: name, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position },
    }),
  ),
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  hook(HOOKS[2] as string, "tool.before_effect"),
  {
    kind: "view",
    contributionId: "checkpoints-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
