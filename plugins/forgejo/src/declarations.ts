import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE, VIEWS } from "./publish.ts";

export const COMMAND = "forge";
export const OBSERVER = "forgejo-observer";
export const SETTLED = "forgejo-settled";
export const PANEL = "forgejo-view";
export const STATUS = "forgejo-status-view";
export const ACTION = { id: "forgejo-action", inputContract: "json-v1", outputContract: "json-v1" };

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Forgejo pull requests, issues and Actions",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "observer",
    contributionId: SETTLED,
    phase: "run.settled",
    handler: { id: OBSERVER, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
  {
    kind: "view",
    contributionId: STATUS,
    viewId: VIEWS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Forgejo" },
    root: { kind: "text", nodeId: "status", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: VIEWS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "forgejo",
      label: "Forgejo",
      children: [
        { kind: "text", nodeId: "idle", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
