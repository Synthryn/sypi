import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";
import { VIEW, VIEW_CONTRIBUTION } from "./publish.ts";

export const COMMAND = "autoresearch";

export const declarations: readonly ContributionDescriptor[] = [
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
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "autoresearch",
      label: "Autoresearch",
      children: [{ kind: "text", nodeId: "idle", text: IDLE }],
    },
    actionHandler: null,
  },
];
