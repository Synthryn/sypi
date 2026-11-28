import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE, VIEW_IDS } from "./consumer.ts";

export const COMMAND = "i18n";
export const OBSERVER = "i18n-observer";
export const ACTION = { id: "i18n-action", inputContract: "json-v1", outputContract: "json-v1" };
export const PANEL = "i18n-view";
export const STATUS = "i18n-status-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Translations",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "observer",
    contributionId: "i18n-settled",
    phase: "run.settled",
    handler: { id: OBSERVER, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
  {
    kind: "view",
    contributionId: STATUS,
    viewId: VIEW_IDS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "i18n" },
    root: { kind: "text", nodeId: "i18n", text: "" },
    actionHandler: null,
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: VIEW_IDS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "i18n",
      label: "Translations",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Rescan" },
      ],
    },
    actionHandler: ACTION,
  },
];
