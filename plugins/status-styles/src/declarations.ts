import type { ContributionDescriptor } from "sypi/sdk/contributions";
import { SEGMENTS } from "./config.ts";
import { PANEL_VIEW } from "./publish.ts";

export const IDLE =
  "Use /status-style to preview status line layouts (Minimal, Developer, Full, Powerline-like) and apply one; /focus-timer start starts a focus timer.";
export const ACTION = {
  id: "status-styles-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const OBSERVER = {
  id: "status-styles-usage",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const HOOK = "status-styles-request-hook";
export const COMMANDS = { style: "status-style", focus: "focus-timer" } as const;
export const segmentContribution = (id: string) => `status-styles-${id}`;

const command = (id: string, description: string): ContributionDescriptor => ({
  kind: "command",
  contributionId: id,
  name: id,
  description,
  handler: { id, inputContract: "json-v1", outputContract: "json-v1" },
  placement: { surface: "command-palette", position: 0 },
});

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  command(
    COMMANDS.style,
    "Preview status line presets (Minimal, Developer, Full, Powerline-like) with live values and apply one; /focus-timer start [minutes] and /focus-timer stop run a focus timer",
  ),
  command(COMMANDS.focus, "Focus timer: /focus-timer start [minutes], /focus-timer stop"),
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: "model.before_request",
    handler: {
      id: HOOK,
      inputContract: "hook-input-v1",
      outputContract: "hook-output-v1",
    },
  },
  {
    kind: "observer",
    contributionId: "status-styles-model-usage",
    phase: "model.usage",
    handler: OBSERVER,
  },
  ...SEGMENTS.map(
    (id): ContributionDescriptor => ({
      kind: "view",
      contributionId: segmentContribution(id),
      viewId: id,
      placement: { surface: "running-work", position: 0 },
      requiredInteractions: ["text"],
      fallback: { kind: "text", text: id },
      root: { kind: "text", nodeId: id, text: "" },
      actionHandler: null,
    }),
  ),
  {
    kind: "view",
    contributionId: "status-styles-view",
    viewId: PANEL_VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "status-style",
      label: "Status styles",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
