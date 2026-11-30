import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { DEFAULTS } from "./config.ts";
import { VIEW } from "./publish.ts";

export const ACTION = {
  id: "screenshot-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const TOOL = "screenshot.capture";
export const VIEW_CONTRIBUTION = "screenshot-view";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  ...manifest.commands.map(
    (command, position): ContributionDescriptor => ({
      kind: "command",
      contributionId: command.id,
      name: command.name,
      description: command.description,
      handler: { id: command.id, inputContract: "json-v1", outputContract: "json-v1" },
      placement: { surface: "command-palette", position },
    }),
  ),
  {
    kind: "view",
    contributionId: VIEW_CONTRIBUTION,
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: DEFAULTS.idleText },
    root: {
      kind: "group",
      nodeId: "screenshot",
      label: DEFAULTS.title,
      children: [
        { kind: "text", nodeId: "idle", text: DEFAULTS.idleText },
        { kind: "button", nodeId: "shot:region", label: DEFAULTS.regionLabel },
      ],
    },
    actionHandler: ACTION,
  },
];
