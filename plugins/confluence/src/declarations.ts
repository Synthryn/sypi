import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";

export const VIEW = "confluence";
export const COMMAND = "confluence";
export const ACTION = {
  id: "confluence-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
/** The registered view draws every node kind it declares; each publication declares only what it uses. */
export const root = {
  kind: "group" as const,
  nodeId: "confluence",
  label: "Confluence",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "input" as const, nodeId: "q", label: "Search Confluence", value: "", maxBytes: 400 },
    { kind: "button" as const, nodeId: "search", label: "Search" },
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
    contributionId: "confluence-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
