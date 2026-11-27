import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "sypi/sdk/contributions";

export const commandHandler = {
  id: "security",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const actionHandler = {
  id: "security-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
export const IDLE = "Use /security to scan this workspace for secrets and risky code.";
export const root = {
  kind: "group" as const,
  nodeId: "security",
  label: "Security scan",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "security",
    name: "security",
    description: "Scan the workspace for secrets, risky code and known-vulnerable dependencies",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "security-view",
    viewId: "security",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
