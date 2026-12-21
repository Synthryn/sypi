import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "deps";
export const IDLE = "Use /deps to see which dependencies are outdated.";
export const ACTION = { id: "deps-action", inputContract: "json-v1", outputContract: "json-v1" };
export const COMMAND = "deps";
export const VULNS = "vulns";
export const root = {
  kind: "group" as const,
  nodeId: "deps",
  label: "Dependency updates",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Rescan" },
  ],
};

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Outdated dependencies",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "command",
    contributionId: VULNS,
    name: VULNS,
    description: manifest.commands[1]?.description ?? "Known vulnerabilities",
    handler: { id: VULNS, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 1 },
  },
  {
    kind: "view",
    contributionId: "deps-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
