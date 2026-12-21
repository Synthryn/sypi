import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverPhase, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { segmentDeclaration, viewDeclaration } from "./panel.ts";

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});
export const HOOKS = ["prompt-hooks", "context-hooks", "tool-hooks"];
export const SETTLE = "settle-hooks";
const observer = (phase: PluginObserverPhase): ContributionDescriptor => ({
  kind: "observer",
  contributionId: `observe-${phase}`,
  phase,
  handler: { id: "observe", inputContract: "observer-v1", outputContract: "observed-v1" },
});
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "hooks",
    name: "hooks",
    description: manifest.commands[0]?.description ?? "Shell hooks and their last runs",
    handler: { id: "hooks", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  segmentDeclaration,
  hook("prompt-hooks", "message.before_request"),
  hook("context-hooks", "model.before_request"),
  hook("tool-hooks", "tool.before_effect"),
  {
    kind: "controller",
    contributionId: SETTLE,
    phase: "run.before_settle",
    handler: { id: SETTLE, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  observer("tool.completed"),
  observer("tool.failed"),
  observer("run.settled"),
  observer("approval.waiting"),
];
