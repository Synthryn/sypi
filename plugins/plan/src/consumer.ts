import { randomUUID } from "node:crypto";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import {
  matchesToolSchema,
  type ContributionDescriptor,
  type ContributionDelivery,
} from "sypi/sdk/contributions";
import { reviewHandler, reviewTool, reviewPaths, type Review } from "./review.ts";

export type Request = <M extends keyof PluginHostMethodMap>(
  method: M,
  params: PluginHostMethodMap[M]["params"],
) => Promise<PluginHostMethodMap[M]["result"]>;
export const commandHandler = { id: "plan", inputContract: "json-v1", outputContract: "json-v1" };
export const actionHandler = {
  id: "plan-action",
  inputContract: "json-v1",
  outputContract: "json-v1",
};
export const handlers = [commandHandler, actionHandler, reviewHandler];
const root = {
  kind: "group" as const,
  nodeId: "plan",
  label: "Planning checklist (not approval)",
  children: [
    { kind: "text" as const, nodeId: "status", text: "Use /plan <text> to create a plan." },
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
export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "plan",
    name: "plan",
    description: "Create or inspect a planning checklist",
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
      text: "Use /plan to inspect planning checklists. Checklists do not approve execution.",
    },
    root,
    actionHandler,
  },
  {
    kind: "command",
    contributionId: "review-command",
    name: "review",
    description: "Request read-only model review of named files",
    handler: { ...commandHandler, id: "review-command" },
    placement: { surface: "command-palette", position: 1 },
  },
  reviewTool,
];
type Plan = {
  id: string;
  text: string;
  stages: string[];
  completed: number;
  done: boolean;
  review?: Review;
};
type State = { schemaVersion: 1; stages: string[]; plans: Plan[]; activeReviewId?: string };
interface Context {
  state: State;
  revision: string | null;
  selected: number;
  draft: string;
  viewRevision: string;
  status: string;
  reviewDraft: string;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stages(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > 16 ||
    !value.every(
      (s: unknown) => typeof s === "string" && s.trim().length > 0 && Buffer.byteLength(s) <= 128,
    )
  )
    throw new Error("Use 1–16 nonempty stage labels, at most 128 bytes each");
  return value as string[];
}
function state(value: unknown): State {
  if (
    !record(value) ||
    value["schemaVersion"] !== 1 ||
    !Array.isArray(value["plans"]) ||
    value["plans"].length > 64
  )
    throw new Error("Unsupported or invalid plan data; retained unchanged");
  stages(value["stages"]);
  for (const plan of value["plans"]) {
    if (
      !record(plan) ||
      typeof plan["id"] !== "string" ||
      typeof plan["text"] !== "string" ||
      !plan["text"].trim() ||
      Buffer.byteLength(plan["text"]) > 4096 ||
      typeof plan["done"] !== "boolean" ||
      !Number.isSafeInteger(plan["completed"]) ||
      (plan["completed"] as number) < 0 ||
      (plan["completed"] as number) > stages(plan["stages"]).length
    )
      throw new Error("Invalid plan data; retained unchanged");
    if (plan["review"] !== undefined) {
      const review = plan["review"];
      if (
        !record(review) ||
        typeof review["id"] !== "string" ||
        !Array.isArray(review["paths"]) ||
        !review["paths"].every((path) => typeof path === "string") ||
        reviewPaths(review["paths"].join(",")).join(",") !== review["paths"].join(",") ||
        JSON.stringify(stages(review["stages"])) !== JSON.stringify(review["stages"]) ||
        (review["result"] !== null &&
          (!record(review["result"]) ||
            !matchesToolSchema(reviewTool.inputSchema, {
              mode: "submit",
              requestId: review["id"],
              ...review["result"],
            }))) ||
        Buffer.byteLength(JSON.stringify(review)) > 12000
      )
        throw new Error("Invalid review data; retained unchanged");
    }
  }
  return value as unknown as State;
}
export class PlanConsumer {
  private readonly contexts = new Map<string, Context>();
  constructor(
    readonly instance: PluginHostInstance,
    private readonly request: Request,
    private readonly view: { registrationId: string; revision: string },
  ) {}
  private key(scope: PluginHostScope) {
    return JSON.stringify([scope.operationId, scope.runId]);
  }
  private async effect(occurrenceId: string, effect: PluginHostEffectSpec) {
    const admitted = await this.request("host.effect.admit", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      remainingMs: 5000,
      effect,
    });
    const result = await this.request("host.effect.execute", {
      instanceId: this.instance.instanceId,
      occurrenceId,
      actionId: admitted.actionId,
      actionRevision: admitted.actionRevision,
      remainingMs: admitted.remainingMs,
    });
    if (result.status !== "completed")
      throw new Error(`${effect.kind}: ${result.status} (${result.reason ?? "unknown"})`);
    return result.value;
  }
  private async save(occurrenceId: string, context: Context, next: State) {
    state(next);
    if (Buffer.byteLength(JSON.stringify(next)) > 48000)
      throw new Error("Plan storage full; existing plans retained");
    const result = await this.effect(occurrenceId, {
      kind: "state.compare-exchange",
      key: "plans",
      expectedRevision: context.revision,
      value: next as unknown as PluginHostJson,
    });
    if (!record(result) || typeof result["revision"] !== "string")
      throw new Error("Invalid state publication response");
    context.revision = result["revision"];
    context.state = next;
  }
  private async publish(occurrenceId: string, scope: PluginHostScope, context: Context) {
    const plan = context.state.plans[context.selected];
    const text = plan
      ? `${context.selected + 1}/${context.state.plans.length}: ${plan.text}\n${plan.stages.map((label, index) => `${index < plan.completed ? "[x]" : "[ ]"} ${label}`).join("\n")}\n${plan.done ? "Done" : "In progress"}`
      : "No plans. Use /plan <text>.";
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.instance.package.id,
          pluginGeneration: this.instance.generation,
          viewId: "plan",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["group", "text", "input", "button"],
        fallback: { kind: "text", text: `${context.status}\n${text}` },
        root: {
          ...root,
          children: [
            {
              kind: "text",
              nodeId: "status",
              text: `${context.status}\n${text}\nChecklist status only; no reviewer or command approval authority.`,
            },
            {
              kind: "text",
              nodeId: "review-result",
              text: plan?.review
                ? JSON.stringify(plan.review)
                : "No review. Enter comma-separated files, request review, then ask the core model to use the selected plan review tool.",
            },
            {
              kind: "input",
              nodeId: "review-files",
              label: "Review files (comma-separated workspace-relative paths)",
              value: context.reviewDraft,
              maxBytes: 4096,
            },
            {
              kind: "button",
              nodeId: "review",
              label: "Request change review",
            },
            ...(
              [
                ["previous", "Previous plan"],
                ["next", "Next plan"],
                ["advance", "Advance stage"],
                ["done", "Mark done"],
              ] as const
            ).map(([nodeId, label]) => ({ kind: "button" as const, nodeId, label })),
            {
              kind: "input",
              nodeId: "stages",
              label: "Stages for new plans (JSON array)",
              value: context.draft,
              maxBytes: 4096,
            },
            { kind: "button", nodeId: "save", label: "Save stages" },
          ],
        },
      },
    };
    const result = await this.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: context.viewRevision,
      delivery,
    });
    if (!record(result) || typeof result["revision"] !== "string")
      throw new Error("Invalid presentation response");
    context.viewRevision = result["revision"];
  }
  async command(occurrenceId: string, scope: PluginHostScope, text?: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      text !== undefined &&
      (typeof text !== "string" || !text.trim() || Buffer.byteLength(text) > 4096)
    )
      throw new Error("Plan text must be 1–4096 bytes");
    const loaded = await this.effect(occurrenceId, { kind: "state.read", key: "plans" });
    if (!record(loaded) || !(loaded["revision"] === null || typeof loaded["revision"] === "string"))
      throw new Error("Invalid state response");
    const current =
      loaded["revision"] === null
        ? { schemaVersion: 1 as const, stages: ["Outline", "Review", "Verify"], plans: [] }
        : state(loaded["value"]);
    const key = this.key(scope);
    const context: Context = {
      state: current,
      revision: loaded["revision"],
      selected: current.plans.length - 1,
      draft: JSON.stringify(current.stages),
      viewRevision: this.contexts.get(key)?.viewRevision ?? this.view.revision,
      status: "Ready",
      reviewDraft: "",
    };
    if (typeof text === "string") {
      const next: State = {
        ...current,
        plans: [
          ...current.plans,
          { id: randomUUID(), text, stages: [...current.stages], completed: 0, done: false },
        ],
      };
      await this.save(occurrenceId, context, next);
      context.selected = next.plans.length - 1;
      context.status = "Plan created";
    }
    this.contexts.set(key, context);
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, state: context.state };
  }
  private async requestReview(occurrenceId: string, context: Context, input: string) {
    const plan = context.state.plans[context.selected];
    if (!plan) throw new Error("Create a plan with /plan first");
    const review: Review = {
      id: randomUUID(),
      paths: reviewPaths(input),
      stages: [...context.state.stages],
      result: null,
    };
    await this.save(occurrenceId, context, {
      ...context.state,
      activeReviewId: review.id,
      plans: context.state.plans.map((item) => (item.id === plan.id ? { ...item, review } : item)),
    });
    context.status =
      "Review requested. Ask the core model to use the explicitly selected plan review tool; per-tool consent is required. No approval authority.";
  }
  async reviewCommand(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    if (typeof input !== "string" || Buffer.byteLength(input) > 4096)
      throw new Error("Use /review file1,file2 after /plan");
    await this.command(occurrenceId, scope);
    const context = this.contexts.get(this.key(scope));
    if (!context) throw new Error("Missing plan context");
    await this.requestReview(occurrenceId, context, input);
    await this.publish(occurrenceId, scope, context);
    return { status: context.status, state: context.state };
  }
  async reviewTool(occurrenceId: string, scope: PluginHostScope, input: unknown) {
    if (!record(input) || !matchesToolSchema(reviewTool.inputSchema, input))
      throw new Error("Invalid review tool input");
    await this.command(occurrenceId, scope);
    const context = this.contexts.get(this.key(scope));
    if (!context) throw new Error("Missing plan context");
    const selectedRequest = input["requestId"] ?? context.state.activeReviewId;
    const plan = context.state.plans.find((item) => item.review?.id === selectedRequest);
    context.selected = plan ? context.state.plans.indexOf(plan) : -1;
    const review = plan?.review;
    if (!plan || !review) throw new Error("Request a review with /review first");
    if (input["mode"] === "inspect")
      return {
        text: JSON.stringify({
          planId: plan.id,
          requestId: review.id,
          paths: review.paths,
          stages: review.stages,
          instruction:
            "Read only these files, review every stage, submit supplied text and findings. Never write files or execute commands. Advisory only.",
        }),
      };
    if (input["requestId"] !== review.id || review.result !== null)
      throw new Error("Stale or completed review request");
    const files = input["files"] as NonNullable<Review["result"]>["files"] | undefined;
    const results = input["stages"] as NonNullable<Review["result"]>["stages"] | undefined;
    if (
      !files ||
      !results ||
      files.length !== review.paths.length ||
      files.some((file, index) => file.path !== review.paths[index]) ||
      results.length !== review.stages.length ||
      results.some(
        (result, index) =>
          result.stage !== review.stages[index] ||
          result.findings.some(
            (finding) =>
              !review.paths.some(
                (path) => finding.location === path || finding.location.startsWith(`${path}:`),
              ),
          ),
      )
    )
      throw new Error(
        "Supply each requested file and stage in order; findings must name a reviewed file",
      );
    const updated = { ...review, result: { files, stages: results } };
    if (Buffer.byteLength(JSON.stringify(updated)) > 12000)
      throw new Error("Review exceeds 12000 bytes; request a smaller file set");
    await this.save(occurrenceId, context, {
      ...context.state,
      plans: context.state.plans.map((item) =>
        item.id === plan.id ? { ...item, review: updated } : item,
      ),
    });
    context.status = "Model review retained (advisory, not approval)";
    await this.publish(occurrenceId, scope, context);
    return { text: context.status };
  }
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const context = this.contexts.get(this.key(params.scope));
    if (!context || params.scope.profileId !== this.instance.profileId)
      throw new Error("Open /plan first");
    try {
      if (params.nodeId === "stages" && params.value.kind === "input")
        context.draft = params.value.text;
      else if (params.nodeId === "review-files" && params.value.kind === "input")
        context.reviewDraft = params.value.text;
      else if (params.value.kind === "press") {
        if (params.nodeId === "previous") context.selected = Math.max(0, context.selected - 1);
        else if (params.nodeId === "next")
          context.selected = Math.min(context.state.plans.length - 1, context.selected + 1);
        else if (params.nodeId === "review")
          await this.requestReview(params.occurrenceId, context, context.reviewDraft);
        else if (params.nodeId === "save") {
          await this.save(params.occurrenceId, context, {
            ...context.state,
            stages: stages(JSON.parse(context.draft)),
          });
          context.status = "Stages saved for future plans";
        } else if (params.nodeId === "advance" || params.nodeId === "done") {
          const plan = context.state.plans[context.selected];
          if (!plan) throw new Error("No plan selected");
          if (plan.done) throw new Error("Plan already done");
          const updated =
            params.nodeId === "done"
              ? { ...plan, completed: plan.stages.length, done: true }
              : { ...plan, completed: Math.min(plan.stages.length, plan.completed + 1) };
          await this.save(params.occurrenceId, context, {
            ...context.state,
            plans: context.state.plans.map((item) => (item.id === plan.id ? updated : item)),
          });
          context.status = "Checklist updated (not approval)";
        } else throw new Error("Unsupported plan action");
      } else throw new Error("Unsupported plan action");
    } catch (error) {
      context.status = `${String(error)}. Reopen /plan to refresh after a conflict.`;
    }
    await this.publish(params.occurrenceId, params.scope, context);
    return { status: context.status, state: context.state };
  }
}
