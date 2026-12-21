import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import { NOTICE, VIEWS } from "./publish.ts";

export const IDLE =
  "Use /budget to see what you spent today and this month by model and what is left of your limits; /budget raise lifts this session's limits.";
export const ACTION = {
  id: "cost-guard-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const OBSERVER = {
  id: "cost-guard-usage",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const HOOKS = ["cost-guard-message", "cost-guard-model"];
export const COMMAND = "budget";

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
      "Spend by model today and this month, what is left of your limits; /budget raise lifts this session's limits",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  hook(HOOKS[0] as string, "message.before_request"),
  hook(HOOKS[1] as string, "model.before_request"),
  {
    kind: "observer",
    contributionId: "cost-guard-model-usage",
    phase: "model.usage",
    handler: OBSERVER,
  },
  {
    kind: "notification",
    contributionId: NOTICE,
    severity: "warning",
    fallback: { kind: "text", text: "Budget" },
  },
  {
    kind: "view",
    contributionId: "cost-guard-status-view",
    viewId: VIEWS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Budget" },
    root: { kind: "text", nodeId: "budget", text: "" },
    actionHandler: null,
    pressCommand: COMMAND,
  },
  {
    kind: "view",
    contributionId: "cost-guard-view",
    viewId: VIEWS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "cost-guard",
      label: "Budget",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
