import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "migrations";
export const IDLE = "Use /migrate to see the project's database migrations.";
export const ACTION = { id: "migrate-action", inputContract: "json-v1", outputContract: "json-v1" };
export const COMMAND = "migrate";
export const root = {
  kind: "group" as const,
  nodeId: "migrations",
  label: "Database migrations",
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
    description: manifest.commands[0]?.description ?? "Database migrations",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "migrations-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
