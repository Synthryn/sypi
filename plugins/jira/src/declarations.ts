import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE, INTERACTIONS } from "./panel.ts";
import { STATUS_VIEW } from "./status.ts";

export const VIEW = "jira";
export const ACTION = { id: "jira-action", inputContract: "json-v1", outputContract: "json-v1" };
export const HOOKS = ["jira-message", "jira-model"];
// A view's required interactions must be exactly the node kinds it draws, so the registered
// placeholder draws all of them and each publication declares only what it uses.
export const root = {
  kind: "group" as const,
  nodeId: "jira",
  label: "Issues",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    {
      kind: "badges" as const,
      nodeId: "badges",
      items: [{ label: "Jira", tone: "neutral" as const }],
    },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

/** The status view is second to last and the panel last: the consumer finds their registrations by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: "jira",
    name: "jira",
    description: manifest.commands[0]?.description ?? "Your open Jira issues",
    handler: { id: "jira", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  {
    kind: "view",
    contributionId: "jira-status-view",
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Jira" },
    root: { kind: "text", nodeId: "linked", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: "jira-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: [...INTERACTIONS],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
