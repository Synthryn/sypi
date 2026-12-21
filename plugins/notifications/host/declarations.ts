import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const commandHandler = {
  id: "notifications",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const observerHandler = {
  id: "notifications-observer",
  inputContract: "observer-v1",
  outputContract: "observed-v1",
};
export const actionHandler = {
  id: "notifications-preferences",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const handlers = [commandHandler, observerHandler, actionHandler];
export const root = {
  kind: "group" as const,
  nodeId: "notifications",
  label: "Notifications",
  children: [
    { kind: "text" as const, nodeId: "status", text: "Notifications ready" },
    {
      kind: "input" as const,
      nodeId: "preferences",
      label: "Preferences (JSON)",
      value: "",
      maxBytes: 4096,
    },
    { kind: "button" as const, nodeId: "save", label: "Save preferences" },
  ],
};
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "notifications",
    name: "notifications",
    description: "Notification status and preferences",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "notifications-view",
    viewId: "notifications",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button"],
    fallback: { kind: "text", text: "Use /notifications to inspect or save a JSON policy." },
    root,
    actionHandler,
  },
  {
    kind: "notification",
    contributionId: "session-status",
    severity: "info",
    fallback: { kind: "text", text: "Session notification status" },
  },
  ...(
    [
      "run.settled",
      "approval.waiting",
      "approval.resolved",
      "run.blocked",
      "compaction.waiting",
      "child.finished",
      "child.failed",
      "session.opened",
      "session.closed",
      "session.attached",
      "session.detached",
    ] as const
  ).map((phase) => ({
    kind: "observer" as const,
    contributionId: phase,
    phase,
    handler: observerHandler,
  })),
];
