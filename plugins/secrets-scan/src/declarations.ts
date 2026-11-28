import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE, VIEW_ID } from "./consumer.ts";

export const COMMAND = "secrets";
export const ACTION = { id: "secrets-action", inputContract: "json-v1", outputContract: "json-v1" };
export const PANEL = "secrets-view";
export const SETTLE = "secrets-guard";

/** The consumer finds the panel's registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Leaked credentials",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: VIEW_ID,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "secrets",
      label: "Secrets",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Rescan" },
      ],
    },
    actionHandler: ACTION,
  },
  {
    kind: "controller",
    contributionId: SETTLE,
    phase: "run.before_settle",
    handler: { id: SETTLE, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];
