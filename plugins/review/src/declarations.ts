import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = { id: "review", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "review-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const IDLE =
  "Use /review to review your uncommitted changes; /review staged, /review commit <rev>, /review <base>, /review <path>, /review <ref1> <ref2> or /review <request> narrow, widen or steer it.";
export const root = {
  kind: "group" as const,
  nodeId: "review",
  label: "Code review",
  children: [{ kind: "text" as const, nodeId: "status", text: IDLE }],
};

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "review",
    name: "review",
    description:
      "Review the working diff (or staged changes, a base ref, a commit, a path) for problems",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "review-view",
    viewId: "review",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: IDLE },
    root,
    actionHandler,
  },
];
