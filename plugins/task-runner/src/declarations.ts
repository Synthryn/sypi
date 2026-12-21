import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverPhase, PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };

export const VIEW = "tasks";
export const IDLE = "Use /tasks to see the project's tasks and run them.";
export const ACTION = { id: "tasks-action", inputContract: "json-v1", outputContract: "json-v1" };
export const HOOK = "tasks-announce";
export const COMMAND = "tasks";
export const OBSERVER = "tasks-session";
/** A session's tasks end when its last client leaves, unless they are services. */
export const OBSERVED: readonly PluginObserverPhase[] = ["session.attached", "session.detached"];
export const root = {
  kind: "group" as const,
  nodeId: "tasks",
  label: "Tasks",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "refresh", label: "Refresh" },
  ],
};

const hookPhase: PluginTransformInput["phase"] = "model.before_request";

/** The view is last: the consumer finds its registration by position. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "The project's tasks",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: hookPhase,
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  ...OBSERVED.map((phase) => ({
    kind: "observer" as const,
    contributionId: `${OBSERVER}-${phase}`,
    phase,
    handler: { id: OBSERVER, inputContract: "observer-v1", outputContract: "observed-v1" },
  })),
  {
    kind: "view",
    contributionId: "tasks-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
