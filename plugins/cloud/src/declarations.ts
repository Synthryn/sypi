import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const IDLE =
  "Use /cloud to see who the cloud clients act as, resources as a table, describe one and read recent logs.";
export const ACTION = { id: "cloud-action", inputContract: "json-v1", outputContract: "json-v1" };
export const COMMAND = "cloud";
export const OBSERVER = {
  id: "cloud-committed",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const COMMITTED = "cloud-message-committed";
export const HOOK = "cloud-model";
export const PANEL = "cloud-view";
export const STATUS = "cloud-status-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Cloud",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: "model.before_request",
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  { kind: "observer", contributionId: COMMITTED, phase: "message.committed", handler: OBSERVER },
  {
    kind: "view",
    contributionId: STATUS,
    viewId: "cloud-status",
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Cloud" },
    root: { kind: "text", nodeId: "cloud", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: "cloud",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "cloud",
      label: "Cloud",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
