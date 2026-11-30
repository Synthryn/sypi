import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "sypi/sdk/contributions";
import { IDLE } from "./rewrite-panel.ts";

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
export const VIEW = "rewrite";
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
// The view is last: the plugin finds its registration by position.
export const declarations: readonly ContributionDescriptor[] = [
  ...manifest.tools,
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
