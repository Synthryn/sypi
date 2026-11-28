import type { ContributionDescriptor } from "sypi/sdk/contributions";
import type { PluginTransformInput } from "sypi/sdk/hooks";
import { VIEWS } from "./publish.ts";

export const IDLE = "Use /style to see the response styles and pick one for this session.";
export const ACTION = {
  id: "output-styles-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const HOOKS = ["output-styles-message", "output-styles-model"];
export const COMMAND = "style";

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description:
      "Pick how the model answers (concise, teaching, reviewer, ...); /style <name> switches",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  {
    kind: "view",
    contributionId: "output-styles-status-view",
    viewId: VIEWS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Style" },
    root: { kind: "text", nodeId: "style", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "output-styles-view",
    viewId: VIEWS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "output-styles",
      label: "Response style",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
