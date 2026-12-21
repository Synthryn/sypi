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
export const HOOKS = ["watch-edits", "format-edits"];
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "format",
    name: "format",
    description: manifest.commands[0]?.description ?? "Format the files the agent changed",
    handler: json("format"),
    placement: { surface: "command-palette", position: 0 },
  },
  viewDeclaration,
  manifest.tools[0] as ContributionDescriptor,
  hook("watch-edits", "tool.before_effect"),
  hook("format-edits", "model.before_request"),
];
