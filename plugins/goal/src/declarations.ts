import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";
import type { PluginObserverPhase } from "@synthryn/sypi/sdk/hooks";
import { NOTICE, VIEW } from "./io.ts";

const handler = (id: string, input = "json-v1", output = "json-v1") => ({
  id,
  inputContract: input,
  outputContract: output,
});
export const COMMAND = handler("goal");
export const CHECKPOINT = handler(
  "goal-checkpoint",
  "goal-checkpoint-input-v1",
  "goal-checkpoint-output-v1",
);
export const COMPLETE = handler(
  "goal-complete",
  "goal-complete-input-v1",
  "goal-complete-output-v1",
);
export const BEFORE_REQUEST = handler("goal-request", "hook-input-v1", "hook-output-v1");
export const SETTLE = handler("goal-settle", "hook-input-v1", "hook-output-v1");
const OBSERVE = handler("goal-observe", "observer-v1", "observed-v1");

export const OBSERVED: readonly PluginObserverPhase[] = [
  "model.usage",
  "tool.finished",
  "run.stopped",
  "run.settled",
];

const text = (max: number) => ({ type: "string", minLength: 1, maxLength: max }) as const;
const summarySchema = {
  type: "object",
  properties: {
    status: { type: "string", maxLength: 32 },
    phase: { type: "string", enum: ["none", "active", "paused", "limited", "blocked", "complete"] },
    goalText: { type: "string", maxLength: 4000 },
    progressNote: { type: "string", maxLength: 1024 },
    tokensUsed: { type: "integer", minimum: 0 },
    tokenBudget: { type: "integer", minimum: 0 },
    turns: { type: "integer", minimum: 0 },
    message: { type: "string", maxLength: 4200 },
  },
  required: [
    "status",
    "phase",
    "goalText",
    "progressNote",
    "tokensUsed",
    "tokenBudget",
    "turns",
    "message",
  ],
  additionalProperties: false,
} as const;

const observer = (phase: PluginObserverPhase): ContributionDescriptor => ({
  kind: "observer",
  contributionId: `goal-observe-${phase}`,
  phase,
  handler: OBSERVE,
});

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "goal",
    name: "goal",
    description: "Set a goal the agent keeps working on until it is verified done",
    handler: COMMAND,
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: VIEW,
    viewId: VIEW,
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["text"],
    fallback: {
      kind: "text",
      text: "Use /goal <objective>, then /goal pause, resume, complete or drop.",
    },
    root: { kind: "text", nodeId: "progress", text: "No goal loaded" },
    actionHandler: null,
  },
  {
    kind: "notification",
    contributionId: NOTICE,
    severity: "info",
    fallback: { kind: "text", text: "Goal" },
  },
  {
    kind: "tool",
    contributionId: "goal-checkpoint",
    description:
      "Record progress on the session's goal, or report it blocked when only the user can unblock it. Never ends the goal.",
    handler: CHECKPOINT,
    inputSchemaRevision: "goal-checkpoint-input-v1",
    outputSchemaRevision: "goal-checkpoint-output-v1",
    inputSchema: {
      type: "object",
      properties: {
        progressNote: text(1024),
        outcome: { type: "string", enum: ["checkpoint", "blocked"] },
      },
      required: ["progressNote", "outcome"],
      additionalProperties: false,
    },
    outputSchema: summarySchema,
    consent: { family: "plugin", capability: "tool.invoke" },
  },
  {
    kind: "tool",
    contributionId: "goal-complete",
    description:
      "Mark the session's goal complete. Call it only after checking the real current state against every requirement, and put that evidence in the call.",
    handler: COMPLETE,
    inputSchemaRevision: "goal-complete-input-v1",
    outputSchemaRevision: "goal-complete-output-v1",
    inputSchema: {
      type: "object",
      properties: { evidence: text(1024) },
      required: ["evidence"],
      additionalProperties: false,
    },
    outputSchema: summarySchema,
    consent: { family: "plugin", capability: "tool.invoke" },
  },
  {
    kind: "transforming-hook",
    contributionId: "goal-request",
    phase: "model.before_request",
    handler: BEFORE_REQUEST,
  },
  {
    kind: "controller",
    contributionId: "goal-settle",
    phase: "run.before_settle",
    handler: SETTLE,
  },
  ...OBSERVED.map(observer),
];
