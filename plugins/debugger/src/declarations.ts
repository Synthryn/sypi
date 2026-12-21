import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = { id: "debug", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "debug-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
export const IDLE = "Use /debug to see the debugging session.";
export const root = {
  kind: "group" as const,
  nodeId: "debug",
  label: "Debugger",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "debug",
    name: "debug",
    description: "Show the debugging session: state, call stack and breakpoints",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "debug-view",
    viewId: "debug",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
