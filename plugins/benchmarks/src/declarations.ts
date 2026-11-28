import type { ContributionDescriptor } from "sypi/sdk/contributions";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "bench";
export const IDLE = "Use /bench to run a benchmark suite, save a baseline and compare runs.";
export const COMMAND = "bench";
export const ACTION = { id: "bench-action", inputContract: "json-v1", outputContract: "json-v1" };

/** The view is last: the plugin finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  ...(manifest.tools as unknown as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Run benchmarks",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "bench-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "bench",
      label: "Benchmarks",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
