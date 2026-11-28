import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const COMMAND = "doctor";
export const ACTION = { id: "doctor-action", inputContract: "json-v1", outputContract: "json-v1" };
export const HOOK = "doctor-start";
export const NOTICE = "doctor-notice";
export const PANEL = "doctor-view";
export const VIEW_ID = "env-doctor";
export const IDLE = "Use /doctor to check your toolchain against what the project asks for.";

/** The consumer finds each registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Toolchain check",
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
    kind: "notification",
    contributionId: NOTICE,
    severity: "warning",
    fallback: { kind: "text", text: "Toolchain" },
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
      nodeId: "env-doctor",
      label: "Toolchain",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Recheck" },
      ],
    },
    actionHandler: ACTION,
  },
];
