import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW_ID = "a11y";
export const COMMAND = "a11y";
export const TOOL = "a11y.audit";
export const IDLE = "Use /a11y to audit a page for accessibility problems.";
export const USAGE = "Use /a11y, /a11y <address>, or /a11y <html file in the workspace>.";
export const ACTION = {
  id: "a11y-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

/** The view is last: the plugin finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Accessibility audit",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "a11y-view",
    viewId: VIEW_ID,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "a11y",
      label: "Accessibility audit",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "audit", label: "Audit" },
      ],
    },
    actionHandler: ACTION,
  },
];
