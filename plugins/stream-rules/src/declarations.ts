import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { viewDeclaration } from "./panel.ts";

const hook = (id: string, phase: PluginTransformInput["phase"]): ContributionDescriptor => ({
  kind: "transforming-hook",
  contributionId: id,
  phase,
  handler: { id, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
});
export const HOOKS = ["watch-text", "remind", "watch-tools"];
export const OBSERVER = "session-ended";
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "rules",
    name: "rules",
    description: manifest.commands[0]?.description ?? "Stream rules and their hit counts",
    handler: { id: "rules", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  hook("watch-text", "message.before_request"),
  hook("remind", "model.before_request"),
  hook("watch-tools", "tool.before_effect"),
  {
    kind: "observer",
    contributionId: OBSERVER,
    phase: "session.closed",
    handler: { id: OBSERVER, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
  {
    kind: "controller",
    contributionId: "watch-stream",
    phase: "stream.watch",
    handler: {
      id: "watch-stream",
      inputContract: "hook-input-v1",
      outputContract: "hook-output-v1",
    },
  },
];
