import {
  Form,
  SearchablePicker,
  createFormTheme,
  createPickerTheme,
  legend,
  mountBoard,
} from "@synthryn/sypi-coding-agent/extension-api";
import { truncateToWidth } from "@synthryn/sypi-tui";
import { materializeTasks } from "./tasks/store.js";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = { minPrimaryColumnWidth: 12, maxPrimaryColumnWidth: 48 };
const TASK_GROUP_SLUG_LENGTH = 48;
const EMPTY_MODAL_LEGEND = () => [""];
export function pickerTheme(host) {
  return {
    ...createPickerTheme(host),
    match: (text) => host.fg("accent", host.bold(text)),
  };
}
export const REVIEW_LEGEND = legend({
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
export function normalizeSteps(raw) {
  return raw.map((step) => step.trim().replace(/\s+/g, " ")).filter((step) => step !== "");
}
export function taskGroupForPlan(plan) {
  const basis = plan.title?.trim() || plan.steps[0]?.trim() || "untitled";
  const slug = basis
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, TASK_GROUP_SLUG_LENGTH);
  return `plan:${slug || "untitled"}`;
}
export function renderPlan(plan) {
  const lines = [];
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
export function approvePlan(plan, cwd) {
  if (plan.approved && plan.taskIds !== undefined) return plan.taskIds;
  const taskGroup = plan.taskGroup ?? taskGroupForPlan(plan);
  const ids = materializeTasks(cwd, plan.steps, { tags: [taskGroup] });
  plan.approved = true;
  plan.taskIds = ids;
  plan.taskGroup = taskGroup;
  return ids;
}
export async function promptInput(ctx, title, placeholder, validate) {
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
      ];
      return new Form({
        fields,
        theme: createFormTheme(host),
        requestRender: host.requestRender,
        onSubmit: ({ value }) => {
          done(value);
        },
        onCancel: () => {
          done(undefined);
        },
      });
    },
    {
      height: "centered",
      title,
      legend: EMPTY_MODAL_LEGEND,
      cancelValue: () => undefined,
      dialog: async () => {
        for (;;) {
          const value = await ctx.ui.input(title, placeholder);
          if (value === undefined || validate?.(value) === undefined) return value;
        }
      },
    },
  );
}
export async function promptIndex(ctx, title, count) {
  const value = await promptInput(ctx, title, `1-${count}`, (candidate) => {
    const n = Number.parseInt(candidate.trim(), 10);
    if (!Number.isInteger(n) || n < 1 || n > count) return `enter a number 1-${count}`;
    return undefined;
  });
  if (value === undefined) return undefined;
  const n = Number.parseInt(value.trim(), 10);
  return n - 1;
}
export async function promptText(ctx, title) {
  const text = (await promptInput(ctx, title))?.trim();
  if (text === undefined) return undefined;
  return text === "" ? undefined : text;
}
const REVIEW_ITEMS = [
  { value: "approve", label: "approve", description: "add this task group to /tasks" },
  { value: "edit", label: "edit step", description: "change a step's text" },
  { value: "add", label: "add step", description: "append a new step" },
  { value: "delete", label: "delete step", description: "remove a step" },
];
export function buildReviewBoard(current, listTheme, done) {
  const picker = new SearchablePicker({
    items: REVIEW_ITEMS,
    theme: listTheme,
    layout: BOARD_LAYOUT,
    maxVisibleRows: BOARD_MAX_VISIBLE,
    legend: false,
    onSelect: ({ value }) => done(value),
    onCancel: () => done(undefined),
  });
  const bodyLines = renderPlan(current).split("\n");
  const footer =
    current.approved || current.steps.length === 0
      ? []
      : [
          `— approve adds ${current.steps.length} task${current.steps.length === 1 ? "" : "s"} to shared /tasks (group: ${current.taskGroup ?? taskGroupForPlan(current)}) —`,
        ];
  return {
    pointerPolicy: "full",
    render: (width, context) => {
      const introduction = [
        ...bodyLines.map((line) => truncateToWidth(line, width, "…")),
        "",
        ...footer.map((line) => truncateToWidth(line, width, "…")),
      ];
      return [...introduction, ...picker.render(width, context?.offset(introduction.length))];
    },
    invalidate: () => {
      picker.invalidate();
    },
    handleInput: (data) => {
      if (data === "q") {
        done(undefined);
        return;
      }
      picker.handleInput(data);
    },
    inputLayer: {
      pointerPolicy: "full",
      handleInput: (event) => {
        if (event.type === "key") {
          if (event.data === "q") done(undefined);
          else picker.inputLayer.handleInput(event);
          return;
        }
        picker.inputLayer.handleInput(event);
      },
    },
    cancelClaim: picker.cancelClaim,
    dispose: () => {
      picker.dispose();
    },
  };
}
