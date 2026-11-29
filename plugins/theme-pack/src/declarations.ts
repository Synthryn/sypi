import type { ContributionDescriptor } from "sypi/sdk/contributions";

const commandHandler = { id: "themes", inputContract: "json-v1", outputContract: "json-v1" };
const actionHandler = {
  id: "themes-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const IDLE = "Use /themes [folder] to install the theme pack.";
export const root = {
  kind: "group" as const,
  nodeId: "themes",
  label: "Theme pack",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "themes",
    name: "themes",
    description: "Install the SyPi theme pack into your user themes folder",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "themes-view",
    viewId: "themes",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
