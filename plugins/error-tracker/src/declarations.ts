import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { COMMAND } from "./consumer.ts";
import { IDLE } from "./panel.ts";
import { VIEW } from "./publish.ts";

export const ACTION = {
  id: "errors-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const PANEL = "errors-view";

/** The consumer finds a registration by its contribution id; the panel is last. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Your unresolved errors",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: PANEL,
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: VIEW,
      label: "Errors",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
