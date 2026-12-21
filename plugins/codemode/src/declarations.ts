import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const RUN = "run";
export const INSTRUCTIONS = "instructions";
export const declarations: readonly ContributionDescriptor[] = [
  manifest.tools[0] as ContributionDescriptor,
  {
    kind: "transforming-hook",
    contributionId: INSTRUCTIONS,
    phase: "model.before_request",
    handler: { id: INSTRUCTIONS, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
];
