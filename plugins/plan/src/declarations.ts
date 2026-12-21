import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import { modeDeclarations } from "./mode-declarations.ts";

const commandHandler = { id: "plan", inputContract: "json-v1", outputContract: "json-v1" };
const actionHandler = {
  id: "plan-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const root = {
  kind: "group" as const,
  nodeId: "plan",
  label: "Planning checklist (not approval)",
  children: [
    {
      kind: "text" as const,
      nodeId: "status",
      text: "Use /plan checklist <text> to create a plan.",
    },
    {
      kind: "input" as const,
      nodeId: "stages",
      label: "Stages for new plans (JSON array)",
      value: "",
      maxBytes: 4096,
    },
    { kind: "button" as const, nodeId: "save", label: "Save stages" },
  ],
};
/** The checklist's declarations come first so their positions stay where they were. */
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "plan",
    name: "plan",
    description:
      "Plan mode: /plan starts it, then approve, revise <what> or cancel; /plan checklist keeps a manual checklist",
    handler: commandHandler,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "plan-view",
    viewId: "plan",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text", "input", "button"],
    fallback: {
      kind: "text",
      text: "Use /plan checklist to inspect planning checklists. Checklists do not approve execution.",
    },
    root,
    actionHandler,
  },
  {
    kind: "command",
    contributionId: "review-command",
    name: "plan-review",
    description: "Request read-only model review of named files",
    handler: { ...commandHandler, id: "review-command" },
    placement: { surface: "command-palette", position: 1 },
  },
  ...modeDeclarations(actionHandler),
];
