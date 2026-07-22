/**
 * jardopi-plan — editable plan preview -> task list (sanctioned command).
 *
 * Pi has no /plan feature. For a multi-step task the agent drafts a numbered
 * plan (`plan op:draft`) that the human reviews and edits inline BEFORE any file
 * is touched; on approval the steps are materialized into the task store,
 * so an approved plan literally becomes the todo list. Nothing is written until
 * approval.
 *
 * Cost bias: the extension is deterministic — it parses, stores, and
 * renders the plan and writes task files. The drafting itself is the model's own
 * turn (no extra LLM call is spawned here) and there is no standing per-turn hook.
 * Plan state lives in session entries (L3); tasks land in the task dir or ~/.pi.
 */
import { type Static, Type } from "typebox";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { Component, SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import { BOARD_LAYOUT, BOARD_MAX_VISIBLE, mountBoard, truncateToWidth } from "../../core/index.ts";
import { type FormStep, runForm } from "../../core/tui/form.ts";
import { type PlanState, normalizeSteps, planMinSteps, renderPlan } from "./plan.ts";
import { materializePlan } from "./taskstore.ts";

const ENTRY_TYPE = "jardopi.plan";
const STATUS_KEY = "jardopi-plan";

interface PlanEntryData {
  plan: PlanState | null;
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

/** The review board's action rows — plan steps shown above, these are the choices. */
const REVIEW_ITEMS: readonly SelectItem[] = [
  { value: "approve", label: "approve", description: "seed the steps as tasks" },
  { value: "edit", label: "edit step", description: "change a step's text" },
  { value: "add", label: "add step", description: "append a new step" },
  { value: "delete", label: "delete step", description: "remove a step" },
];

/** The review board's key legend (canonical form; escape leads with `q`). */
const REVIEW_LEGEND = "↑↓ move · enter select · q/esc cancel";

/**
 * The review board's inner component: the numbered plan rendered as the body,
 * with the action rows ({@link REVIEW_ITEMS}) as a `SelectList` beneath it.
 * `done` resolves the chosen action value, or undefined on escape. Body lines
 * truncate to the render width so the card can never wrap.
 */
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
  "Awaiting the user's review — nothing has been written. The user edits/approves this plan " +
  "inline (/plan); do NOT modify any files until it is approved. Once the user approves, the " +
  "steps become the task list.";

export default function (pi: ExtensionAPI): void {
  let plan: PlanState | null = null;

  const persist = (): void => {
    pi.appendEntry(ENTRY_TYPE, { plan } satisfies PlanEntryData);
  };

  const render = (ctx: ExtensionContext): void => {
    if (plan === null || plan.approved) {
      ctx.ui.setStatus(STATUS_KEY, undefined);
      return;
    }
    const n = plan.steps.length;
    ctx.ui.setStatus(STATUS_KEY, `plan: ${n} step${n === 1 ? "" : "s"} (draft)`);
  };

  /** Materialize the active plan's steps as tasks; mark it approved. Throws Error. */
  const approve = (current: PlanState, cwd: string): string[] => {
    const ids = materializePlan(cwd, current.steps);
    current.approved = true;
    current.taskIds = ids;
    persist();
    return ids;
  };

  pi.registerTool({
    name: "plan",
    label: "Plan",
    description:
      "Editable plan preview that becomes the task list. Prefer a plan for multi-step work " +
      "(default: 3+ steps, tunable via profile plan.minSteps). plan op:draft proposes numbered " +
      "steps and writes NOTHING — the user reviews/edits inline and approves, and only then " +
      "(op:approve, or the user via /plan) are the steps materialized as tasks. op:show shows " +
      "the plan, op:clear discards it. Do not edit files until the plan is approved.",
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
          persist();
          render(ctx);
          return {
            content: [{ type: "text", text: `${renderPlan(plan)}\n\n${DRAFT_HINT}` }],
            details: { steps: plan.steps, approved: false },
          };
        }
        if (params.op === "show") {
          return {
            content: [{ type: "text", text: plan === null ? "no active plan" : renderPlan(plan) }],
            details: { plan },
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
          return {
            content: [
              {
                type: "text",
                text: `plan approved — ${ids.length} task${ids.length === 1 ? "" : "s"} created: ${ids.join(", ")}. Proceed with the implementation.`,
              },
            ],
            details: { taskIds: ids },
          };
        }
        // op:clear
        const had = plan !== null;
        plan = null;
        persist();
        render(ctx);
        return {
          content: [{ type: "text", text: had ? "plan cleared" : "no plan was active" }],
          details: { plan: null },
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: (error as Error).message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });

  /**
   * Interactive review: a centered board that shows the numbered plan as its
   * body and offers approve/edit/add/delete as its choices (esc → nothing
   * written). Edits run through centered forms (step number, new text). The plan
   * data flow is unchanged — only its presentation moved from a notify-dump +
   * select loop to a proper board.
   */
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

      // "start"/"begin" read as "start planning", not as the task itself — a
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

      // /plan <task…> — ask the agent to draft a plan. This is the model's own
      // turn (no LLM call spawned here).
      sendDraftRequest(trimmed, ctx);
    },
  });

  // Restore the active plan across reload/resume from session entries (last wins).
  pi.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isPlanEntry(entry)) plan = entry.data.plan;
    }
    render(ctx);
  });
}
