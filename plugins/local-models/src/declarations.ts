import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";
import { STATUS_VIEW, VIEW } from "./publish.ts";

export const COMMAND = "models-local";
export const HOOK = "local-models-message";
export const ACTION = {
  id: "local-models-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

/** The status view is second to last and the panel last: the consumer finds their registrations by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Local model servers",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: "message.before_request",
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "view",
    contributionId: "local-models-status-view",
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Local models" },
    root: { kind: "text", nodeId: "running", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "local-models-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "local-models",
      label: "Local models",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
