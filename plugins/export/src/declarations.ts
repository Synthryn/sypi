import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

const commandHandler = { id: "export", inputContract: "json-v1", outputContract: "json-v1" };
const actionHandler = {
  id: "export-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};

const IDLE = "Use /export [path] [--format html|md] to preview a session export.";
export const root = {
  kind: "group" as const,
  nodeId: "export",
  label: "Export session",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "export",
    name: "export",
    description: "Export this session to an HTML or Markdown file",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "export-view",
    viewId: "export",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
