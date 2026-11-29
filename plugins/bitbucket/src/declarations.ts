import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./panel.ts";

export const VIEW = "bitbucket";
export const COMMAND = "bitbucket";
export const ACTION = {
  id: "bitbucket-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
/** The registered view draws every node kind it declares; each publication declares only what it uses. */
export const root = {
  kind: "group" as const,
  nodeId: "bitbucket",
  label: "Bitbucket",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "input" as const, nodeId: "compose", label: "Comment", value: "", maxBytes: 400 },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as ContributionDescriptor[]),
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
    contributionId: "bitbucket-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
