import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const IDLE =
  "Use /k8s to see the current context and namespace, its resources as a table, describe an object and diff a manifest.";
export const ACTION = { id: "k8s-action", inputContract: "json-v1", outputContract: "json-v1" };
export const COMMAND = "k8s";
export const OBSERVER = {
  id: "k8s-committed",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const COMMITTED = "k8s-message-committed";
export const HOOK = "k8s-model";
export const PANEL = "k8s-view";
export const STATUS = "k8s-status-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Kubernetes",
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
    viewId: "k8s-status",
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Kubernetes" },
    root: { kind: "text", nodeId: "k8s", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: "k8s",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "k8s",
      label: "Kubernetes",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
