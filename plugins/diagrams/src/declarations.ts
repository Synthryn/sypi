import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const GUIDANCE_HOOK = "guidance";
// The host validates the tool declaration against the reviewed manifest before registration.
export const declarations: readonly ContributionDescriptor[] = [
  manifest.tools[0] as ContributionDescriptor,
  {
    kind: "transforming-hook",
    contributionId: GUIDANCE_HOOK,
    phase: "model.before_request",
    handler: {
      id: GUIDANCE_HOOK,
      inputContract: "hook-input-v1",
      outputContract: "hook-output-v1",
    },
  },
];
