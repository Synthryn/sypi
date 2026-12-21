import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = { id: "init", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "init-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const IDLE = "Use /init to draft the project instructions file for this workspace.";
// A view's required interactions must be exactly the node kinds it draws, so the registered
// placeholder draws all five and each published phase declares only what it uses.
export const INTERACTIONS = ["group", "text", "diff", "input", "button"] as const;
export const root = {
  kind: "group" as const,
  nodeId: "init",
  label: "Project instructions",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    { kind: "diff" as const, nodeId: "diff", label: "", text: "" },
    { kind: "input" as const, nodeId: "draft", label: "Draft", value: "", maxBytes: 16000 },
    { kind: "button" as const, nodeId: "save", label: "Save" },
  ],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "init",
    name: "init",
    description: "Draft the project instructions file from the workspace and save it on approval",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "init-view",
    viewId: "init",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: [...INTERACTIONS],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
