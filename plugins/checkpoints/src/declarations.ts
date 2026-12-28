import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";

export const VIEW = "checkpoints";
export const IDLE =
  "Use /rewind to see what the agent changed turn by turn and restore it; /undo reverts the last turn, /redo brings it back.";
const ACTION = {
  id: "checkpoints-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMANDS = ["rewind", "undo", "redo", "checkpoints"] as const;
export const NOTICE = "checkpoints-notice";
export const STATUS = "checkpoints-status";
const OBSERVER = {
  id: "checkpoints-run-settled",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
const FINISHED = { ...OBSERVER, id: "checkpoints-tool-finished" };
const DELETED = { ...OBSERVER, id: "checkpoints-session-deleted" };
export const TOOLS = ["context-checkpoint", "context-rewind", "new-context"] as const;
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
  checkpoints: "List the files the agent changed in its last turn, with +/- line counts",
};
const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

const text = (max: number) => ({ type: "string", minLength: 1, maxLength: max }) as const;
const messageSchema = {
  type: "object",
  properties: { message: { type: "string", maxLength: 300 } },
  required: ["message"],
  additionalProperties: false,
} as const;
const tool = (
  id: (typeof TOOLS)[number],
  description: string,
  field: string,
  max: number,
  everyCall?: true,
): ContributionDescriptor => ({
  kind: "tool",
  contributionId: id,
  description,
  handler: { id, inputContract: `${id}-input-v1`, outputContract: `${id}-output-v1` },
  inputSchemaRevision: `${id}-input-v1`,
  outputSchemaRevision: `${id}-output-v1`,
  inputSchema: {
    type: "object",
    properties: { [field]: text(max) },
    required: [field],
    additionalProperties: false,
  },
  outputSchema: messageSchema,
  consent: { family: "plugin", capability: "tool.invoke", ...(everyCall && { everyCall }) },
});

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...COMMANDS.map((name, position): ContributionDescriptor => ({
    kind: "command",
    contributionId: name,
    name,
    description: describe[name],
    handler: { id: name, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position },
  })),
  tool(
    "context-checkpoint",
    "Save a point in this conversation before exploratory work, with a short goal for the exploration. Finish it with rewind.",
    "goal",
    200,
  ),
  tool(
    "context-rewind",
    "End the exploration since the last checkpoint with a concise report. Later requests carry the report instead of the exploration. Files are not reverted.",
    "report",
    4000,
  ),
  tool(
    "new-context",
    "Start a new session seeded with a handoff note, after the user approves. The current session stays as it is.",
    "note",
    4000,
    true,
  ),
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  hook(HOOKS[2] as string, "tool.before_effect"),
  { kind: "observer", contributionId: OBSERVER.id, phase: "run.settled", handler: OBSERVER },
  { kind: "observer", contributionId: FINISHED.id, phase: "tool.finished", handler: FINISHED },
  { kind: "observer", contributionId: DELETED.id, phase: "session.deleted", handler: DELETED },
  {
    kind: "notification",
    contributionId: NOTICE,
    severity: "info",
    fallback: { kind: "text", text: "Files changed" },
  },
  {
    kind: "view",
    contributionId: "checkpoints-status-view",
    viewId: STATUS,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Checkpoints" },
    root: { kind: "text", nodeId: "count", text: "" },
    actionHandler: null,
    pressCommand: "rewind",
  },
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
