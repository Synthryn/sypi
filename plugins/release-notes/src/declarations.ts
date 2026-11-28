import type { ContributionDescriptor } from "sypi/sdk/contributions";

export const commandHandler = {
  id: "release-notes",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const actionHandler = {
  id: "release-notes-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const IDLE =
  "Use /release-notes to draft release notes from your git history; /release-notes v1.2.0..v1.3.0 picks the range.";
export const root = {
  kind: "group" as const,
  nodeId: "release-notes",
  label: "Release notes",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "release-notes",
    name: "release-notes",
    description:
      "Draft release notes and a changelog entry from git history, with a version bump suggestion",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "release-notes-view",
    viewId: "release-notes",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
