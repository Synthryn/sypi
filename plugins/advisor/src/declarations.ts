import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { viewDeclaration } from "./panel.ts";

const json = (id: string) => ({ id, inputContract: "json-v1", outputContract: "json-v1" });
const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});
export const SETTLE = "advisor-settle";
export const HOOKS = ["observe-messages", "nudge", "watch-tools"];
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "advisor",
    name: "advisor",
    description: manifest.commands[0]?.description ?? "Second opinion from an advisor model",
    handler: json("advisor"),
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  manifest.tools[0] as ContributionDescriptor,
  hook("observe-messages", "message.before_request"),
  hook("nudge", "model.before_request"),
  hook("watch-tools", "tool.before_effect"),
  {
    kind: "controller",
    contributionId: SETTLE,
    phase: "run.before_settle",
    handler: { id: SETTLE, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];
