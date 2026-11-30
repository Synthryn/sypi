import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./view.ts";

export const VIEW = "heartbeat";
export const NOTICE = "heartbeat-notice";
export const ACTION = {
  id: "heartbeat-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const root = {
  kind: "group" as const,
  nodeId: "heartbeat",
  label: "Heartbeat",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

/** The notice, then the view: the main program finds a registration by its position. */
export const declarations: readonly ContributionDescriptor[] = [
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
    kind: "notification",
    contributionId: NOTICE,
    severity: "warning",
    fallback: { kind: "text", text: "Heartbeat" },
  },
  {
    kind: "view",
    contributionId: "heartbeat-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
