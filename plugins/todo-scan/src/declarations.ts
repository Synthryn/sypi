import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE, VIEWS } from "./consumer.ts";

export const COMMAND = "todos-code";
export const OBSERVER = "todo-scan-observer";
export const HOOK = "todo-scan-message";
export const ACTION = {
  id: "todo-scan-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const PANEL = "todo-scan-view";
export const STATUS = "todo-scan-status-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Code markers",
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
    kind: "observer",
    contributionId: "todo-scan-settled",
    phase: "run.settled",
    handler: { id: OBSERVER, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
  {
    kind: "view",
    contributionId: STATUS,
    viewId: VIEWS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Todos" },
    root: { kind: "text", nodeId: "todos", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: VIEWS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "todo-scan",
      label: "Code markers",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Rescan" },
      ],
    },
    actionHandler: ACTION,
  },
];
