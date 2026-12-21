import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = { id: "ssh", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "ssh-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
export const IDLE = "Use /ssh to manage remote hosts.";
export const root = {
  kind: "group" as const,
  nodeId: "ssh",
  label: "Remote hosts",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

// The host validates tool declarations against the reviewed manifest before registering them.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: "ssh",
    name: "ssh",
    description: "Manage remote hosts: approval, reachability, added hosts and limits",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "ssh-view",
    viewId: "ssh",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
