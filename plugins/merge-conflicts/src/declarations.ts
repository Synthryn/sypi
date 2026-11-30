import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";

export const VIEW = "conflicts";
export const COMMAND = "conflicts";
export const ACTION = {
  id: "conflicts-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
/** The registered view draws every node kind it declares; each publication declares only what it uses. */
export const root = {
  kind: "group" as const,
  nodeId: "conflicts",
  label: "Merge conflicts",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    {
      kind: "input" as const,
      nodeId: "edit",
      label: "Edit result",
      value: "",
      maxBytes: 12000,
      multiline: true as const,
      rows: 6,
    },
    {
      kind: "table" as const,
      nodeId: "sides",
      columns: [{ label: "Ours", align: "left" as const }],
      rows: [],
    },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as ContributionDescriptor[]),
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
    contributionId: "conflicts-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button", "table"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
