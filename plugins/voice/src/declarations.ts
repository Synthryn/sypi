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
export const HOOKS = ["observe-messages", "nudge"];
const OBSERVED = ["approval.waiting", "run.settled", "message.committed"] as const;
export const declarations: readonly ContributionDescriptor[] = [
  manifest.tools[0] as ContributionDescriptor,
  ...manifest.commands.map((command, position): ContributionDescriptor => ({
    kind: "command",
    contributionId: command.id,
    name: command.name,
    description: command.description,
    handler: json(command.id),
    placement: { surface: "command-palette", position },
  })),
  viewDeclaration,
  hook("observe-messages", "message.before_request"),
  hook("nudge", "model.before_request"),
  ...OBSERVED.map((phase): ContributionDescriptor => ({
    kind: "observer",
    contributionId: phase,
    phase,
    handler: {
      id: "voice-observer",
      inputContract: "observer-v1",
      outputContract: "observed-v1",
    },
    // The committed reply is what /speak reads, so this one asks for the text.
    ...(phase === "message.committed" ? { includeText: true as const } : {}),
  })),
];
/** Where the view and the first observer sit in `declarations`. */
export const VIEW = 1 + manifest.commands.length;
export const FIRST_OBSERVER = VIEW + 1 + HOOKS.length;
