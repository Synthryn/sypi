import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = manifest.tools;
