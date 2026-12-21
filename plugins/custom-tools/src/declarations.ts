import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const LIST = "custom.list";
export const RUN = "custom.run";
export const declarations: readonly ContributionDescriptor[] =
  manifest.tools as ContributionDescriptor[];
