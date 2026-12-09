import { readFileSync } from "node:fs";
import { STATUS_VIEW } from "./status.ts";
import type { ContributionDescriptor } from "sypi/sdk/contributions";

const manifest: {
  tools: readonly ContributionDescriptor[];
  commands: readonly { id: string; name: string; description: string }[];
} = JSON.parse(readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"));
export const COMMAND = "browser";
export const SETTLED = "browser-settled";
export const STATUS = "browser-relay-status";
// The host validates these declarations against the reviewed manifest before registration.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.commands.map(
    ({ id, name, description }): ContributionDescriptor => ({
      kind: "command",
      contributionId: id,
      name,
      description,
      handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position: 0 },
    }),
  ),
  ...manifest.tools,
  {
    kind: "view",
    contributionId: STATUS,
    viewId: STATUS_VIEW,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Chrome relay" },
    root: { kind: "text", nodeId: "relay", text: "" },
    actionHandler: null,
  },
  {
    kind: "observer",
    contributionId: SETTLED,
    phase: "run.settled",
    handler: { id: SETTLED, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
];
