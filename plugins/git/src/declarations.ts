import { readFileSync } from "node:fs";
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

const manifest: { tools: readonly ContributionDescriptor[] } = JSON.parse(
  readFileSync(new URL("../sypi-plugin.json", import.meta.url), "utf8"),
);
const commandHandler = { id: "commit", inputContract: "json-v1", outputContract: "json-v1" };
const splitHandler = { id: "commit-split", inputContract: "json-v1", outputContract: "json-v1" };
const wtHandler = { id: "wt", inputContract: "json-v1", outputContract: "json-v1" };
const actionHandler = {
  id: "commit-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
const IDLE = "Use /commit to review staged changes and write a commit message.";
// A view's required interactions must be exactly the node kinds it draws, so the registered
// placeholder draws all seven and each published phase declares only what it uses.
export const INTERACTIONS = ["group", "text", "choice", "input", "button", "diff", "code"] as const;
export const root = {
  kind: "group" as const,
  nodeId: "panel",
  label: "Commit",
  children: [
    { kind: "text" as const, nodeId: "status", text: IDLE },
    {
      kind: "choice" as const,
      nodeId: "files",
      label: "Files to stage",
      options: [{ id: "stage", label: "Stage" }],
      selectedId: null,
    },
    {
      kind: "input" as const,
      nodeId: "message",
      label: "Commit message",
      value: "",
      maxBytes: 8192,
    },
    { kind: "button" as const, nodeId: "discard", label: "Cancel" },
    { kind: "diff" as const, nodeId: "hunk", label: "file", text: "" },
    { kind: "code" as const, nodeId: "lines", language: "diff", text: "" },
  ],
};
// The host validates the tool declarations against the reviewed manifest before registration.
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "commit",
    name: "commit",
    description:
      "Propose a Conventional Commit message for the staged changes and commit on approval",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "command",
    contributionId: "commit-split",
    name: "commit-split",
    description:
      "Split the working-tree changes into several atomic commits and commit on approval",
    handler: splitHandler,
    placement: { surface: "command-palette", position: 1 },
  },
  {
    kind: "command",
    contributionId: "wt",
    name: "wt",
    description:
      "List, create (/wt new <branch> [base]), move this session's changes into (/wt move <branch>) or remove (/wt rm <branch>) worktrees for parallel agents",
    handler: wtHandler,
    placement: { surface: "command-palette", position: 2 },
  },
  {
    kind: "view",
    contributionId: "commit-view",
    viewId: "commit",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: [...INTERACTIONS],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
  ...manifest.tools,
];
