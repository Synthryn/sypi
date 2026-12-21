import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { modeViewDeclaration } from "./mode-view.ts";

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});

export const SUBMIT = "submit";
export const SETTLE = "plan-settle";
export const HOOKS = ["plan-before-model", "plan-before-tool", SETTLE];

/**
 * What plan mode adds to the registry, after the checklist's declarations so their positions
 * (the view's registration among them) stay where they were: the mode panel, the `submit` tool
 * the agent hands its plan in with, and the two request hooks that hold changes and pin the plan.
 */
export const modeDeclarations = (actionHandler: {
  id: string;
  inputContract: string;
  outputContract: string;
}): readonly ContributionDescriptor[] => [
  modeViewDeclaration(actionHandler),
  manifest.tools[0] as ContributionDescriptor,
  hook("plan-before-model", "model.before_request"),
  hook("plan-before-tool", "tool.before_effect"),
  {
    kind: "controller",
    contributionId: SETTLE,
    phase: "run.before_settle",
    handler: { id: SETTLE, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];
