import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "sypi/sdk/contributions";

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
// The host validates these declarations against the reviewed manifest before registration.
export const toolDeclarations = manifest.tools;
