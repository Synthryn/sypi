import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = { id: "eval", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "eval-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
export const IDLE = "Use /eval to see the code kernels.";
export const root = {
  kind: "group" as const,
  nodeId: "eval",
  label: "Code kernels",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "eval",
    name: "eval",
    description: "Show the code kernels: what runs, recent cells and reset",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "eval-view",
    viewId: "eval",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
