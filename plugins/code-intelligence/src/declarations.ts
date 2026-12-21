import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import { IDLE } from "./rewrite-panel.ts";
import {
  DIAGNOSTICS_COMMAND,
  DIAGNOSTICS_VIEW,
  USAGE,
  DIAGNOSTICS_ACTION,
  diagnosticsRoot,
} from "./diagnostics-command.ts";

const manifest: {
  tools: readonly ContributionDescriptor[];
  commands: readonly { description: string }[];
} = JSON.parse(readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"));
export const VIEW = "rewrite";
/** The request hook that adds the opt-in workspace map. */
export const MAP_HOOK = "code-repo-map";
/**
 * The agent's own file tools are noted by an observer of finished calls (what happened) and a request
 * hook (the note). The hook before a call, which sees each read's path, is registered only while
 * `outlineOnRead` or `syntaxRepair` is on: any such hook makes the host run reads one at a time and refuse a write or edit
 * whose hook input exceeds its limit.
 */
export const READ_HOOK = "code-watch-reads";
export const NOTE_HOOK = "code-tool-notes";
export const OBSERVE = "code-observe-tools";
export const OBSERVER = "code-observe-tool-finished";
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
    requiredInteractions: ["group", "text", "button"],
    fallback: { kind: "text", text: USAGE },
    root: diagnosticsRoot,
    actionHandler: DIAGNOSTICS_ACTION,
  },
  {
    kind: "transforming-hook",
    contributionId: MAP_HOOK,
    phase: "model.before_request",
    handler: { id: MAP_HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "transforming-hook",
    contributionId: READ_HOOK,
    phase: "tool.before_effect",
    handler: { id: READ_HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
  },
  {
    kind: "observer",
    contributionId: OBSERVER,
    phase: "tool.finished",
    handler: { id: OBSERVE, inputContract: "observer-v1", outputContract: "observed-v1" },
  },
  {
    kind: "transforming-hook",
    contributionId: NOTE_HOOK,
    phase: "model.before_request",
    handler: { id: NOTE_HOOK, inputContract: "hook-input-v1", outputContract: "hook-output-v1" },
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

export const ASK_TOOL = "code.ask";

/**
 * What a run registers: the hook before a call only when `outlineOnRead` or `syntaxRepair` is on, and
 * `code.ask` (whose description costs prompt on every request) only when `ask` is on.
 */
export const declarationsFor = (
  beforeCalls: boolean,
  ask = false,
): readonly ContributionDescriptor[] =>
  declarations.filter(
    (item) =>
      (beforeCalls || item.contributionId !== READ_HOOK) &&
      (ask || item.contributionId !== ASK_TOOL),
  );
