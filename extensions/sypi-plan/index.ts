/**
 * sypi-plan: the surface half of the core plan subsystem.
 *
 * Pi has no /plan feature. For a multi-step task the agent drafts a numbered
 * plan (`plan op:draft`) that the human reviews and edits inline before any
 * file is touched; on approval the steps are materialized into the task
 * store, so an approved plan becomes the todo list. Deterministic — no
 * extra LLM call; the only standing hook is the draft tool gate.
 *
 * The plan model, the approval pipeline and the task-file writer live in
 * `core/plan.ts` and `core/taskstore.ts`. This file owns the tool, the command,
 * the review board, persisting the draft across a resume, the draft tool gate
 * (`gate.ts` — file mutation is blocked in code while a draft awaits approval),
 * and the mode's token meter.
 */
import { type Static, Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent";
import { getSelectListTheme } from "@synthryn/sypi-coding-agent";
import type { Component, SelectItem, SelectListTheme } from "@synthryn/sypi-tui";
import { SelectList } from "@synthryn/sypi-tui";
import { BOARD_LAYOUT, BOARD_MAX_VISIBLE, mountBoard } from "../../core/tui/board.ts";
import { genericToolCard, strArg, toolCardRenderers } from "../../core/toolcard.ts";
import { truncateToWidth } from "../../core/width.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";
import {
  approvePlan,
  type PlanState,
  normalizeSteps,
  planMinSteps,
  renderPlan,
} from "../../core/plan.ts";
import { estimateTokens } from "../../core/tokens.ts";
import { type DraftBlock, gateDraftToolCall } from "./gate.ts";

const ENTRY_TYPE = "sypi.plan";
const STATUS_KEY = "sypi-plan";

interface PlanEntryData {
  plan: PlanState | null;
  /** Mode-injected token estimate at write time (absent in older entries). */
  modeTokens?: number;
}

function isPlanEntry(entry: unknown): entry is { customType: string; data: PlanEntryData } {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  return record["type"] === "custom" && record["customType"] === ENTRY_TYPE;
}

const parameters = Type.Object({
  op: Type.Union(
    [Type.Literal("draft"), Type.Literal("show"), Type.Literal("approve"), Type.Literal("clear")],
    {
      description:
        "draft: propose a numbered plan for review (writes NOTHING) · show: show the current " +
        "plan · approve: the user approved — materialize the steps as tasks · clear: discard it",
    },
  ),
  steps: Type.Optional(
    Type.Array(Type.String(), { description: "ordered plan steps, one per item (op:draft)" }),
  ),
  title: Type.Optional(Type.String({ description: "what the plan is for (op:draft)" })),
});

type Params = Static<typeof parameters>;

/**
 * Prompt for a 1-based step number in a centered form and return its 0-based
 * index, or undefined when the user escapes. An out-of-range/non-numeric entry
 * re-prompts (form `validate`) rather than silently cancelling.
 */
async function promptIndex(
  ctx: ExtensionContext,
  title: string,
  count: number,
): Promise<number | undefined> {
  const step: FormStep = {
    kind: "input",
    key: "n",
    title,
    placeholder: `1-${count}`,
    validate: (value: string): string | undefined => {
      const n = Number.parseInt(value.trim(), 10);
      if (!Number.isInteger(n) || n < 1 || n > count) return `enter a number 1-${count}`;
      return undefined;
    },
  };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return undefined;
  const n = Number.parseInt((result.values["n"] ?? "").trim(), 10);
  return n - 1;
}

/**
 * Prompt for a line of free text in a centered form; undefined on escape or an
 * empty entry. Used for the edit-step and add-step text inputs.
 */
async function promptText(ctx: ExtensionContext, title: string): Promise<string | undefined> {
  const step: FormStep = { kind: "input", key: "text", title };
  const result = await runForm(ctx, [step], getSelectListTheme(), "centered");
  if (result.aborted) return undefined;
  const text = (result.values["text"] ?? "").trim();
  return text === "" ? undefined : text;
}

/** The review board's action rows; plan steps shown above, these are the choices. */
const REVIEW_ITEMS: readonly SelectItem[] = [
  { value: "approve", label: "approve", description: "seed the steps as tasks" },
  { value: "edit", label: "edit step", description: "change a step's text" },
  { value: "add", label: "add step", description: "append a new step" },
  { value: "delete", label: "delete step", description: "remove a step" },
];

/** The review board's key legend (canonical form; escape leads with `q`). */
const REVIEW_LEGEND = "↑↓ move · enter select · q/esc cancel";

/** Body lines truncate to the render width so the card can never wrap. */
export function buildReviewBoard(
  current: PlanState,
  listTheme: SelectListTheme,
  done: (action: string | undefined) => void,
): Component {
  const list = new SelectList([...REVIEW_ITEMS], BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  const bodyLines = renderPlan(current).split("\n");
  return {
    render: (width: number): string[] => [
      ...bodyLines.map((line) => truncateToWidth(line, width, "…")),
      "",
      ...list.render(width),
    ],
    invalidate: (): void => {
      list.invalidate();
    },
    handleInput: (data: string): void => {
      list.handleInput(data);
    },
  };
}

const DRAFT_HINT =
  "Awaiting the user's review — nothing has been written, and file-mutating tool calls are " +
  "blocked until the plan is approved. The user edits/approves this plan inline (/plan). Once " +
  "the user approves, the steps become the task list.";

const TOOL_DESCRIPTION =
  "Editable plan preview that becomes the task list. Prefer a plan for multi-step work " +
  "(default: 3+ steps, tunable via profile plan.minSteps). plan op:draft proposes numbered " +
  "steps and writes NOTHING — the user reviews/edits inline and approves, and only then " +
  "(op:approve, or the user via /plan) are the steps materialized as tasks. op:show shows " +
  "the plan, op:clear discards it. While a draft awaits approval, file-mutating tool calls " +
  "are blocked.";

/** Standing per-session cost of having the mode: the tool description in the roster. */
const DESCRIPTION_TOKENS = estimateTokens(TOOL_DESCRIPTION);

export default function (pi: ExtensionAPI): void {
  let plan: PlanState | null = null;
  // Tokens the mode itself has injected into model context this session: draft
  // results, op outputs, gate block reasons, and drafting guidance. The roster
  // description (DESCRIPTION_TOKENS) is the fixed cost on top.
  let modeTokens = 0;

  const charge = (text: string): void => {
    modeTokens += estimateTokens(text);
  };

  const costLine = (): string =>
    `plan mode cost: ~${modeTokens} tokens injected + ~${DESCRIPTION_TOKENS} standing (tool description)`;

  const persist = (): void => {
    pi.appendEntry(ENTRY_TYPE, { plan, modeTokens } satisfies PlanEntryData);
  };

  const render = (ctx: ExtensionContext): void => {
    if (plan === null || plan.approved) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    const n = plan.steps.length;
    ctx.ui.setStatus(STATUS_KEY, `plan: ${n} step${n === 1 ? "" : "s"} (draft)`);
  };

  /** Approve through core, then persist the now-approved plan. Throws Error. */
  const approve = (current: PlanState, cwd: string): string[] => {
    const ids = approvePlan(current, cwd);
    persist();
    return ids;
  };

  pi.registerTool({
    ...toolCardRenderers("plan", genericToolCard({ target: (a) => strArg(a, "op") ?? "" })),
    name: "plan",
    label: "Plan",
    description: TOOL_DESCRIPTION,
    parameters,
    async execute(_id, params: Params, _signal, _onUpdate, ctx) {
      try {
        if (params.op === "draft") {
          const steps = normalizeSteps(params.steps ?? []);
          if (steps.length === 0) throw new Error("op:draft requires at least one non-empty step");
          plan = {
            steps,
            approved: false,
            ...(params.title !== undefined && params.title.trim() !== ""
              ? { title: params.title.trim() }
              : {}),
          };
          const text = `${renderPlan(plan)}\n\n${DRAFT_HINT}`;
          charge(text);
          persist();
          render(ctx);
          return {
            content: [{ type: "text", text }],
            details: { steps: plan.steps, approved: false, modeTokens },
          };
        }
        if (params.op === "show") {
          const text = plan === null ? "no active plan" : renderPlan(plan);
          charge(text);
          return {
            content: [{ type: "text", text }],
            details: { plan, modeTokens, descriptionTokens: DESCRIPTION_TOKENS },
          };
        }
        if (params.op === "approve") {
          if (plan === null) throw new Error("no plan to approve — draft one first");
          if (plan.approved && plan.taskIds !== undefined) {
            return {
              content: [{ type: "text", text: `already approved: ${plan.taskIds.join(", ")}` }],
              details: { taskIds: plan.taskIds },
            };
          }
          const ids = approve(plan, ctx.cwd);
          render(ctx);
          const text =
            `plan approved — ${ids.length} task${ids.length === 1 ? "" : "s"} created: ` +
            `${ids.join(", ")}. Proceed with the implementation.\n${costLine()}`;
          charge(text);
          return {
            content: [{ type: "text", text }],
            details: { taskIds: ids, modeTokens },
          };
        }
        // op:clear
        const had = plan !== null;
        plan = null;
        const text = had ? `plan cleared\n${costLine()}` : "no plan was active";
        charge(text);
        persist();
        render(ctx);
        return {
          content: [{ type: "text", text }],
          details: { plan: null, modeTokens },
        };
      } catch (error) {
        const message = (error as Error).message;
        charge(message);
        return {
          content: [{ type: "text", text: message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });

  const review = async (ctx: ExtensionContext): Promise<void> => {
    const listTheme = getSelectListTheme();
    for (;;) {
      const current = plan;
      if (current === null) return;
      const action = await mountBoard<string | undefined>(
        ctx,
        (done) => buildReviewBoard(current, listTheme, done),
        { height: "centered", title: "plan review", legend: () => [REVIEW_LEGEND] },
      );
      if (action === undefined) {
        ctx.ui.notify("plan not approved — nothing written", "info");
        return;
      }
      if (action === "approve") {
        try {
          const ids = approve(current, ctx.cwd);
          render(ctx);
          ctx.ui.notify(
            `plan approved — ${ids.length} task${ids.length === 1 ? "" : "s"}: ${ids.join(", ")}`,
            "info",
          );
        } catch (error) {
          ctx.ui.notify((error as Error).message, "warning");
        }
        return;
      }
      if (action === "edit") {
        const idx = await promptIndex(ctx, "step number to edit", current.steps.length);
        if (idx === undefined) continue;
        const text = await promptText(ctx, `new text for step ${idx + 1}`);
        if (text === undefined) continue;
        current.steps[idx] = text;
        persist();
        render(ctx);
        continue;
      }
      if (action === "add") {
        const text = await promptText(ctx, "new step text");
        if (text === undefined) continue;
        current.steps.push(text);
        persist();
        render(ctx);
        continue;
      }
      // delete
      const idx = await promptIndex(ctx, "step number to delete", current.steps.length);
      if (idx === undefined) continue;
      current.steps.splice(idx, 1);
      persist();
      render(ctx);
    }
  };

  const USAGE =
    "editable plan -> task list. /plan <task…> asks the agent to draft a plan · " +
    "/plan reviews & edits the draft, then approve to seed tasks · /plan approve · " +
    "/plan show · /plan clear";

  /**
   * Ask the agent (its own turn, no LLM call spawned here) to draft a plan for
   * `goal`. Callers are responsible for ensuring `goal` is a real task
   * description, not a bare keyword/placeholder.
   */
  const sendDraftRequest = (goal: string, ctx: ExtensionContext): void => {
    const guidance =
      `Draft a step-by-step plan for: ${goal}\n` +
      `Call plan op:draft with the numbered steps. Do not edit any files until I approve ` +
      `the plan (tasks of ${planMinSteps(ctx.cwd)}+ steps should always be planned first).`;
    charge(guidance);
    if (ctx.isIdle()) pi.sendUserMessage(guidance);
    else pi.sendUserMessage(guidance, { deliverAs: "steer" });
  };

  pi.registerCommand("plan", {
    description:
      "Draft, edit, and approve a plan that becomes the task list: /plan [<task> | show | approve | clear]",
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      const keyword = trimmed.toLowerCase();

      if (keyword === "clear" || keyword === "done") {
        const had = plan !== null;
        plan = null;
        persist();
        render(ctx);
        ctx.ui.notify(had ? "plan cleared" : "no plan was active", "info");
        return;
      }
      if (keyword === "show") {
        ctx.ui.notify(plan === null ? "no active plan" : renderPlan(plan), "info");
        return;
      }
      if (keyword === "approve" || keyword === "ok" || keyword === "go") {
        if (plan === null) {
          ctx.ui.notify("no plan to approve — draft one first", "warning");
          return;
        }
        try {
          const ids = approve(plan, ctx.cwd);
          render(ctx);
          ctx.ui.notify(`plan approved — ${ids.length} task(s): ${ids.join(", ")}`, "info");
        } catch (error) {
          ctx.ui.notify((error as Error).message, "warning");
        }
        return;
      }
      if (trimmed === "") {
        if (plan === null) {
          ctx.ui.notify(USAGE, "info");
          return;
        }
        if (!ctx.hasUI) {
          ctx.ui.notify(renderPlan(plan), "info");
          return;
        }
        await review(ctx);
        return;
      }

      // "start"/"begin" read as "start planning", not as the task itself; a
      // bare `/plan start` must not be forwarded as the literal goal. Ask for
      // the real goal instead of drafting a plan "for: start".
      if (keyword === "start" || keyword === "begin") {
        if (!ctx.hasUI) {
          ctx.ui.notify("plan: what do you want to plan — try /plan <task description>", "info");
          return;
        }
        const result = await runForm(
          ctx,
          [
            {
              kind: "input",
              key: "goal",
              title: "what to plan",
              placeholder: "e.g. add rate limiting to the API",
            },
          ],
          getSelectListTheme(),
          "centered",
        );
        const goal = result.aborted ? undefined : (result.values["goal"] ?? "").trim();
        if (goal === undefined || goal === "") {
          ctx.ui.notify("plan: no goal given — nothing drafted", "info");
          return;
        }
        sendDraftRequest(goal, ctx);
        return;
      }

      // /plan <task…>: ask the agent to draft a plan. This is the model's own
      // turn (no LLM call spawned here).
      sendDraftRequest(trimmed, ctx);
    },
  });

  // The enforcement half of the draft contract: while a plan awaits approval,
  // file mutation is blocked in code, not by the hint text alone.
  pi.on("tool_call", (event, ctx): DraftBlock | undefined => {
    if (plan === null || plan.approved) return undefined;
    const typed = event as unknown as { toolName: string; input: Record<string, unknown> };
    const blocked = gateDraftToolCall(typed.toolName, typed.input, ctx.cwd);
    if (blocked !== undefined) charge(blocked.reason);
    return blocked;
  });

  // Restore the active plan across reload/resume from session entries (last wins).
  pi.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isPlanEntry(entry)) {
        plan = entry.data.plan;
        modeTokens = entry.data.modeTokens ?? modeTokens;
      }
    }
    render(ctx);
  });
}
