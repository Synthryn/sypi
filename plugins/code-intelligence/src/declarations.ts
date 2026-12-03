import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "sypi/sdk/contributions";
import { IDLE } from "./rewrite-panel.ts";
import {
  DIAGNOSTICS_COMMAND,
  DIAGNOSTICS_VIEW,
  USAGE,
  diagnosticsRoot,
} from "./diagnostics-command.ts";

const manifest: {
  tools: readonly ContributionDescriptor[];
  commands: readonly { description: string }[];
} = JSON.parse(readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"));
export const VIEW = "rewrite";
/** The request hook that adds the opt-in workspace map. */
export const MAP_HOOK = "code-repo-map";
export const ACTION = {
  id: "rewrite-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
/** The registered view draws every node kind it declares; each publication declares only what it uses. */
export const root = {
  kind: "group" as const,
  nodeId: "rewrite",
  label: "Structural rewrite",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "button" as const, nodeId: "apply", label: "Apply selected" },
    { kind: "diff" as const, nodeId: "preview", label: "file", text: "" },
  ],
};

// The host validates these declarations against the reviewed manifest before registration.
// The rewrite view is last: the plugin finds its registration by position.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
  {
    kind: "command",
    contributionId: DIAGNOSTICS_COMMAND,
    name: DIAGNOSTICS_COMMAND,
    description: manifest.commands[0]?.description ?? "Diagnostics",
    handler: {
      id: DIAGNOSTICS_COMMAND,
      inputContract: "json-v1",
      outputContract: "json-v1",
    },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "diagnostics-view",
    viewId: DIAGNOSTICS_VIEW,
    placement: { surface: "session-panel", position: 1 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: USAGE },
    root: diagnosticsRoot,
    actionHandler: null,
  },
  {
    kind: "transforming-hook",
    contributionId: MAP_HOOK,
    phase: "model.before_request",
    handler: { id: MAP_HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "view",
    contributionId: "rewrite-view",
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "button", "diff"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler: ACTION,
  },
];
