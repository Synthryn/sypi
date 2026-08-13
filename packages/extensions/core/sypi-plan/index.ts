/**
 * sypi-plan: the consolidated plan + task-board package.
 *
 * SyPi's baseline ships no /plan, so this package adds one. For a multi-step
 * task the agent drafts a numbered
 * plan (`plan op:draft`) that the human reviews and edits inline before any
 * file is touched; on approval the steps are materialized into the task
 * store, so an approved plan becomes the task board. Deterministic — no
 * extra LLM call; the only standing hook is the draft tool gate.
 *
 * The markdown task store, the `/tasks` command, and the `tasks` tool (the
 * former sypi-tasks package) ship in `tasks/` — this package owns the plan
 * model, command, review UI, persistence, draft gate, token meter, and the
 * task board runtime. Extensions never depend on each other, so the runtime
 * is inlined rather than imported from a sibling package.
 */
import { type Static, Type } from "typebox";
import {
  Form,
  SearchablePicker,
  legend,
  mountBoard,
  type BoardHost,
  type ExtensionAPI,
  type ExtensionContext,
  type FormTheme,
  type PickerItem,
  type SearchablePickerTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
import { type Component, type RenderContext, truncateToWidth } from "@synthryn/sypi-tui";

import { materializeTasks } from "./tasks/store.ts";
import { type DraftBlock, gateDraftToolCall } from "./gate.ts";
import { registerPlanSettings } from "./settings.ts";

export interface PlanState {
  title?: string;
  steps: string[];
  approved: boolean;
  taskIds?: string[];
  /** Existing task-board tag shared by every task seeded from this draft. */
  taskGroup?: string;
}

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 } as const;
const TASK_GROUP_SLUG_LENGTH = 48;
const EMPTY_MODAL_LEGEND = (): string[] => [""];

function pickerTheme(host: BoardHost): SearchablePickerTheme {
  return {
    selectedPrefix: (text): string => host.fg("accent", text),
    selectedText: (text): string => host.fg("accent", text),
    description: (text): string => host.fg("muted", text),
    scrollInfo: (text): string => host.fg("muted", text),
    noMatch: (text): string => host.fg("muted", text),
    match: (text): string => host.fg("accent", host.bold(text)),
    legend: (text): string => host.fg("dim", text),
  };
}

function textFormTheme(host: BoardHost): FormTheme {
  return {
    ...pickerTheme(host),
    label: (text, focused): string =>
      focused ? host.fg("accent", host.bold(text)) : host.bold(text),
    value: (text, focused): string => host.fg(focused ? "accent" : "muted", text),
    fieldDescription: (text): string => host.fg("muted", text),
    error: (text): string => host.fg("error", text),
    action: (text, enabled): string =>
      enabled ? host.fg("accent", host.bold(text)) : host.fg("dim", text),
    legend: (text): string => host.fg("dim", text),
  };
}

const REVIEW_LEGEND = legend({
  bindings: [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\x1b[A", -1],
        ["\x1b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel", "hover"],
      pointerHint: "wheel",
      action: "move",
    },
    {
      kind: "activate",
      capability: "commit",
      keys: [["\r", 0]],
      keyHint: "enter",
      pointers: ["click"],
      pointerHint: "click",
      action: "select",
    },
    {
      kind: "cancel",
      capability: "dismiss",
      keys: [
        ["q", 0],
        ["\x1b", 0],
      ],
      keyHint: "q/esc",
      pointers: ["outside"],
      pointerHint: "click outside",
      action: "close",
    },
  ],
});

export function normalizeSteps(raw: readonly string[]): string[] {
  return raw.map((step) => step.trim().replace(/\s+/g, " ")).filter((step) => step !== "");
}

/** Stable, human-readable tag for the task group created by a plan. */
export function taskGroupForPlan(plan: Pick<PlanState, "title" | "steps">): string {
  const basis = plan.title?.trim() || plan.steps[0]?.trim() || "untitled";
  const slug = basis
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TASK_GROUP_SLUG_LENGTH);
  return `plan:${slug || "untitled"}`;
}

export function renderPlan(plan: PlanState): string {
  const lines: string[] = [];
  if (plan.title !== undefined && plan.title !== "") lines.push(`plan: ${plan.title}`);
  plan.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step}`);
  });
  if (plan.steps.length === 0) lines.push("(no steps)");
  if (plan.taskGroup !== undefined) lines.push(`task group: ${plan.taskGroup}`);
  if (plan.approved && plan.taskIds !== undefined && plan.taskIds.length > 0) {
    lines.push(`approved -> ${plan.taskIds.join(", ")}`);
  }
  return lines.join("\n");
}

function approvePlan(plan: PlanState, cwd: string): string[] {
  if (plan.approved && plan.taskIds !== undefined) return plan.taskIds;
  const taskGroup = plan.taskGroup ?? taskGroupForPlan(plan);
  const ids = materializeTasks(cwd, plan.steps, { tags: [taskGroup] });
  plan.approved = true;
  plan.taskIds = ids;
  plan.taskGroup = taskGroup;
  return ids;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

function planMinSteps(ctx: ExtensionContext): number {
  const raw = ctx.readScopedSettings("plan")?.["minSteps"];
  return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 3;
}

async function promptInput(
  ctx: ExtensionContext,
  title: string,
  placeholder?: string,
  validate?: (value: string) => string | undefined,
): Promise<string | undefined> {
  return mountBoard(
    ctx,
    (done, host) => {
      const fields = [
        {
          kind: "text",
          key: "value",
          label: "value",
          initialValue: "",
          ...(placeholder === undefined ? {} : { placeholder }),
          ...(validate === undefined ? {} : { validate }),
        },
      ] as const;
      return new Form({
        fields,
        theme: textFormTheme(host),
        requestRender: host.requestRender,
        onSubmit: ({ value }): void => {
          done(value);
        },
        onCancel: (): void => {
          done(undefined);
        },
      });
    },
    {
      height: "centered",
      title,
      // The Form renders its own responsive interaction legend. Suppress the
      // centered board's list default because `q` is valid text here.
      legend: EMPTY_MODAL_LEGEND,
      cancelValue: (): undefined => undefined,
      dialog: async (): Promise<string | undefined> => {
        for (;;) {
          const value = await ctx.ui.input(title, placeholder);
          if (value === undefined || validate?.(value) === undefined) return value;
        }
      },
    },
  );
}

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
  // No approve op: approval is the user's, through /plan. The op union is the
  // enforcement — a tool the model can use to lift its own gate is not a gate.
  op: Type.Union([Type.Literal("draft"), Type.Literal("show"), Type.Literal("clear")], {
    description:
      "draft: propose a numbered plan for review (writes NOTHING) · show: show the current " +
      "plan · clear: discard it",
  }),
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
  const value = await promptInput(
    ctx,
    title,
    `1-${count}`,
    (candidate: string): string | undefined => {
      const n = Number.parseInt(candidate.trim(), 10);
      if (!Number.isInteger(n) || n < 1 || n > count) return `enter a number 1-${count}`;
      return undefined;
    },
  );
  if (value === undefined) return undefined;
  const n = Number.parseInt(value.trim(), 10);
  return n - 1;
}

/**
 * Prompt for a line of free text in a centered form; undefined on escape or an
 * empty entry. Used for the edit-step and add-step text inputs.
 */
async function promptText(ctx: ExtensionContext, title: string): Promise<string | undefined> {
  const text = (await promptInput(ctx, title))?.trim();
  if (text === undefined) return undefined;
  return text === "" ? undefined : text;
}

/** The review board's action rows; plan steps shown above, these are the choices. */
const REVIEW_ITEMS: readonly PickerItem<string>[] = [
  { value: "approve", label: "approve", description: "add this task group to /tasks" },
  { value: "edit", label: "edit step", description: "change a step's text" },
  { value: "add", label: "add step", description: "append a new step" },
  { value: "delete", label: "delete step", description: "remove a step" },
];

/** Body lines truncate to the render width so the card can never wrap. */
export function buildReviewBoard(
  current: PlanState,
  listTheme: SearchablePickerTheme,
  done: (action: string | undefined) => void,
): Component {
  const picker = new SearchablePicker({
    items: REVIEW_ITEMS,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelect: ({ value }): void => done(value),
    onCancel: (): void => done(undefined),
  });
  const bodyLines = renderPlan(current).split("\n");
  // The generated task list is the step list itself: tell the reviewer what
  // approve does with it before they confirm.
  const footer =
    current.approved || current.steps.length === 0
      ? []
      : [
          `— approve adds ${current.steps.length} task${current.steps.length === 1 ? "" : "s"} to shared /tasks (group: ${current.taskGroup ?? taskGroupForPlan(current)}) —`,
        ];
  return {
    pointerPolicy: "full",
    render: (width: number, context?: RenderContext): string[] => {
      const introduction = [
        ...bodyLines.map((line) => truncateToWidth(line, width, "…")),
        "",
        ...footer.map((line) => truncateToWidth(line, width, "…")),
      ];
      return [...introduction, ...picker.render(width, context?.offset(introduction.length))];
    },
    invalidate: (): void => {
      picker.invalidate();
    },
    handleInput: (data: string): void => {
      // `q` dismisses alongside Esc, matching the host's DISMISS_BINDING: a
      // soft keyboard has no Esc. Safe here because the surface is a list,
      // not a text field.
      if (data === "q") {
        done(undefined);
        return;
      }
      picker.handleInput(data);
    },
    inputLayer: {
      pointerPolicy: "full",
      handleInput: (event): void => {
        if (event.type === "key") {
          if (event.data === "q") done(undefined);
          else picker.inputLayer.handleInput(event);
          return;
        }
        picker.inputLayer.handleInput(event);
      },
    },
    cancelClaim: picker.cancelClaim,
    dispose: (): void => {
      picker.dispose();
    },
  };
}

const DRAFT_HINT =
  "Awaiting the user's review — nothing has been written, and file-mutating tool calls are " +
  "blocked until the task draft is approved. The user edits/approves this draft inline (/plan). " +
  "Once approved, its steps become one tagged task group on the shared /tasks board.";

const TOOL_DESCRIPTION =
  "editable task-group draft for the shared /tasks board. prefer a draft for multi-step work " +
  "(default: 3+ steps, tunable via profile plan.minSteps). op:draft proposes numbered steps " +
  "and writes NOTHING, op:show shows the draft, op:clear discards it. only the user approves, " +
  "inline through /plan — there is no approve op, so wait for them. approval writes one tagged " +
  "task per step to /tasks; file-mutating tool calls stay blocked while a draft awaits approval";

/** Standing per-session cost of having the mode: the tool description in the roster. */
const DESCRIPTION_TOKENS = estimateTokens(TOOL_DESCRIPTION);

export default function (api: ExtensionAPI): void {
  registerPlanSettings(api);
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
    api.appendEntry(ENTRY_TYPE, { plan, modeTokens } satisfies PlanEntryData);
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

  api.registerTool({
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
            taskGroup: taskGroupForPlan({
              steps,
              ...(params.title !== undefined && params.title.trim() !== ""
                ? { title: params.title.trim() }
                : {}),
            }),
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
            details: {
              steps: plan.steps,
              approved: false,
              taskGroup: plan.taskGroup,
              modeTokens,
            },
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
        if (params.op === "clear") {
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
        }
        // Unreachable through a validated call; a host that skipped validation
        // must not have an unknown op fall through into one of the real ops.
        throw new Error(
          `unknown op ${String(params.op)} — use draft, show, or clear; only the user approves, ` +
            `through /plan`,
        );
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
    // A concurrent `plan op:draft` replaces the module-level `plan` while this
    // loop is awaiting user input on `current`. Re-checking identity at every
    // commit point (rather than trusting the stale `current` reference) means
    // a superseded edit is reported, not silently dropped on the floor.
    const supersededBy = (current: PlanState): boolean => {
      if (plan === current) return false;
      ctx.ui.notify(
        "plan changed while you were reviewing it — your changes were not applied",
        "warning",
      );
      return true;
    };
    for (;;) {
      const current = plan;
      if (current === null) return;
      const action = await mountBoard<string | undefined>(
        ctx,
        (done, host) => buildReviewBoard(current, pickerTheme(host), done),
        {
          title: "plan review",
          legend: REVIEW_LEGEND,
          cancelValue: (): undefined => undefined,
        },
      );
      if (supersededBy(current)) continue;
      if (action === undefined) {
        ctx.ui.notify("plan not approved — nothing written", "info");
        return;
      }
      if (action === "approve") {
        try {
          const ids = approve(current, ctx.cwd);
          render(ctx);
          ctx.ui.notify(
            `task group approved — ${ids.length} task${ids.length === 1 ? "" : "s"} added to /tasks: ${ids.join(", ")}`,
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
        if (supersededBy(current)) continue;
        current.steps[idx] = text;
        persist();
        render(ctx);
        continue;
      }
      if (action === "add") {
        const text = await promptText(ctx, "new step text");
        if (text === undefined) continue;
        if (supersededBy(current)) continue;
        current.steps.push(text);
        persist();
        render(ctx);
        continue;
      }
      // delete
      const idx = await promptIndex(ctx, "step number to delete", current.steps.length);
      if (idx === undefined) continue;
      if (supersededBy(current)) continue;
      const confirmed = await ctx.ui.confirm(
        "delete step",
        `delete step ${idx + 1}: ${current.steps[idx]}`,
      );
      if (!confirmed) continue;
      current.steps.splice(idx, 1);
      persist();
      render(ctx);
    }
  };

  const USAGE =
    "shared task board workflow: /plan <task…> drafts a task group · " +
    "/plan reviews & edits it · /plan approve adds its tagged tasks to /tasks · " +
    "/plan show · /plan clear · /tasks opens the shared board";

  /**
   * Ask the agent (its own turn, no LLM call spawned here) to draft a plan for
   * `goal`. Callers are responsible for ensuring `goal` is a real task
   * description, not a bare keyword/placeholder.
   */
  const sendDraftRequest = (goal: string, ctx: ExtensionContext): void => {
    const guidance =
      `Draft a step-by-step plan for: ${goal}\n` +
      `Call plan op:draft with the numbered steps. Do not edit any files until I approve ` +
      `the plan (tasks of ${planMinSteps(ctx)}+ steps should always be planned first).`;
    charge(guidance);
    if (ctx.isIdle()) api.sendUserMessage(guidance);
    else api.sendUserMessage(guidance, { deliverAs: "steer" });
  };

  api.registerCommand("plan", {
    description:
      "draft a tagged task group for the shared /tasks board: /plan [<task> | show | approve | clear]",
    handler: async (args, ctx): Promise<void> => {
      const trimmed = args.trim();
      const keyword = trimmed.toLowerCase();

      if (keyword === "clear" || keyword === "done") {
        if (plan === null) {
          ctx.ui.notify("no plan was active", "info");
          return;
        }
        const confirmed = await ctx.ui.confirm(
          "clear plan",
          `discard the ${plan.steps.length}-step plan?`,
        );
        if (!confirmed) return;
        plan = null;
        persist();
        render(ctx);
        ctx.ui.notify("plan cleared", "info");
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
          ctx.ui.notify(
            `task group approved — ${ids.length} task${ids.length === 1 ? "" : "s"} added to /tasks: ${ids.join(", ")}`,
            "info",
          );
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
        const goal = (
          await promptInput(ctx, "what to plan", "e.g. add rate limiting to the API")
        )?.trim();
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
  api.on("tool_call", (event, ctx): DraftBlock | undefined => {
    if (plan === null || plan.approved) return undefined;
    const typed = event as unknown as { toolName: string; input: Record<string, unknown> };
    const blocked = gateDraftToolCall(typed.toolName, typed.input, ctx.cwd);
    if (blocked !== undefined) charge(blocked.reason);
    return blocked;
  });

  // Restore the active plan across reload/resume from session entries (last wins).
  api.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isPlanEntry(entry)) {
        plan = entry.data.plan;
        modeTokens = entry.data.modeTokens ?? modeTokens;
      }
    }
    render(ctx);
  });
}
