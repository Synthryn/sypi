import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./consumer.ts";
import { VIEWS } from "./publish.ts";

export const ACTION = {
  id: "tail-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const COMMAND = "tail";
export const PANEL = "tail-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Tail",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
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
      nodeId: "tail",
      label: "Tail",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
