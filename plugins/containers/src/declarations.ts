import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginTransformInput } from "@synthryn/sypi/sdk/hooks";
import manifest from "../sypi-plugin.json" with { type: "json" };
import { IDLE } from "./consumer.ts";
import { VIEWS } from "./publish.ts";

export const ACTION = {
  id: "containers-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const HOOK = "containers-status-hook";
export const COMMAND = "containers";

const hookPhase: PluginTransformInput["phase"] = "model.before_request";

/** The consumer finds a registration by its contribution id. */
export const declarations: readonly ContributionDescriptor[] = [
  // Bundled manifest JSON; manifest-contract.ts validates every declaration in the plugin tests.
  ...(manifest.tools as readonly ContributionDescriptor[]),
  {
    kind: "command",
    contributionId: COMMAND,
    name: COMMAND,
    description: manifest.commands[0]?.description ?? "Containers",
    handler: { id: COMMAND, inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "transforming-hook",
    contributionId: HOOK,
    phase: hookPhase,
    handler: { id: HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "view",
    contributionId: "containers-status-view",
    viewId: VIEWS.status,
    placement: { surface: "running-work", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "Containers" },
    root: { kind: "text", nodeId: "status", text: "" },
    actionHandler: null,
    pressCommand: COMMAND,
  },
  {
    kind: "view",
    contributionId: "containers-view",
    viewId: VIEWS.panel,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: IDLE },
    root: {
      kind: "group",
      nodeId: "containers",
      label: "Containers",
      children: [
        { kind: "text", nodeId: "status", text: IDLE },
        { kind: "button", nodeId: "refresh", label: "Refresh" },
      ],
    },
    actionHandler: ACTION,
  },
];
