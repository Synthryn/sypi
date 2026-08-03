/**
 * Native markdown task store. One `tasks` tool (op: list|show|create|move|
 * assign|commit) plus one command: bare `/tasks` opens the editable board,
 * `/tasks board` renders the read-only Kanban. The store interops with an
 * existing in-repo `.ordna`/`tasks` source when present, else keeps per-repo
 * state under `~/.sypi`. Ids are prefix-agnostic (T-/MEM-/J-…); `depends_on`
 * edges hide blocked tasks until their dependencies clear.
 */
import {
  getSelectListTheme,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@synthryn/sypi-tui";
import { Input, SelectList, truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import {
  type BoardStyle,
  createTaskKanban,
  KANBAN_HINT,
  PLAIN_STYLE,
  renderKanban,
} from "./board.ts";
import { parseTaskArgs, taskCommandParams, taskParameters, TASKS_USAGE } from "./command.ts";
import type { TaskDoc } from "./frontmatter.ts";
import { runTaskOperation, showTask, taskLine } from "./task-operations.ts";
import {
  assignTask,
  blockingDeps,
  buildBoard,
  createTask,
  listTasks,
  moveTask,
  openStore,
  readTask,
  type TaskStore,
  terminalStatus,
  updateTask,
} from "./store.ts";

type Fg = (color: ThemeColor, text: string) => string;
type LineBuilder = (width: number) => string[];

interface BoardHost {
  readonly requestRender: () => void;
  readonly fg: Fg;
  readonly bold: (text: string) => string;
}

interface MountOptions<T> {
  readonly title: string;
  readonly legend?: LineBuilder;
  readonly cancelValue: () => T;
  readonly dialog?: () => Promise<T>;
  readonly headless?: () => T | Promise<T>;
}

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};

function clampLines(lines: readonly string[], width: number): string[] {
  const limit = Math.max(1, width);
  return lines.map((line) =>
    visibleWidth(line) <= limit ? line : truncateToWidth(line, limit, "…"),
  );
}

async function mountBoard<T>(
  ctx: ExtensionCommandContext,
  build: (done: (value: T) => void, host: BoardHost) => Component,
  options: MountOptions<T>,
): Promise<T> {
  if (typeof ctx.ui.runBoard === "function") {
    const result = await ctx.ui.runBoard({
      factory: (tui, theme, _keybindings, done) =>
        build(done, {
          requestRender: (): void => {
            tui.requestRender();
          },
          fg: (color, text): string => theme.fg(color, text),
          bold: (text): string => theme.bold(text),
        }),
      frame: {
        title: options.title,
        ...(options.legend === undefined ? {} : { legend: options.legend }),
        cancelValue: options.cancelValue,
      },
      dialog: options.dialog ?? (async (): Promise<T> => options.cancelValue()),
      headless: options.headless ?? options.cancelValue,
    });
    return result.value;
  }
  return ctx.ui.custom(
    (tui, theme, _keybindings, done) =>
      build(done, {
        requestRender: (): void => {
          tui.requestRender();
        },
        fg: (color, text): string => theme.fg(color, text),
        bold: (text): string => theme.bold(text),
      }),
    { overlay: true },
  );
}

async function pickValue(
  ctx: ExtensionCommandContext,
  items: readonly SelectItem[],
  listTheme: SelectListTheme = getSelectListTheme(),
  title: string = "select",
): Promise<string | undefined> {
  return mountBoard(
    ctx,
    (done) => {
      const list = new SelectList([...items], BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
      list.onSelect = (item): void => {
        done(item.value);
      };
      list.onCancel = (): void => {
        done(undefined);
      };
      return list;
    },
    {
      title,
      cancelValue: (): undefined => undefined,
      dialog: async (): Promise<string | undefined> => {
        const label = await ctx.ui.select(
          title,
          items.map((item) => item.label),
        );
        return items.find((item) => item.label === label)?.value;
      },
    },
  );
}

function renderColumns(left: LineBuilder, right: LineBuilder, width: number): string[] {
  if (width < TWO_PANE_COLLAPSE) return [...left(width), "", ...right(width)];
  const gap = 3;
  const leftWidth = Math.min(LIST_PANE_WIDTH, Math.max(1, width - gap - 1));
  const rightWidth = Math.max(1, width - leftWidth - gap);
  const leftLines = left(leftWidth);
  const rightLines = right(rightWidth);
  const rows = Math.max(leftLines.length, rightLines.length);
  const output: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    const leftLine = truncateToWidth(leftLines[row] ?? "", leftWidth, "…");
    const padding = " ".repeat(Math.max(0, leftWidth - visibleWidth(leftLine)) + gap);
    output.push(`${leftLine}${padding}${rightLines[row] ?? ""}`);
  }
  return output;
}

export type { TaskParams } from "./command.ts";
/** One row action the board resolves to (undefined = esc/cancel). */
export type BoardAction =
  | { kind: "show"; id: string }
  | { kind: "create" }
  | { kind: "edit"; id: string }
  | { kind: "move"; id: string }
  | { kind: "assign"; id: string };

/** One-line key legend — drawn on the centered frame's bottom rule. */
export const BOARD_HINT = "enter show · c create · e edit · m move · a assign · q/esc close";

const LIST_PANE_WIDTH = 34;
const TWO_PANE_COLLAPSE = 62;
const DETAIL_BODY_LINES = 8;

export function buildTaskRows(docs: readonly TaskDoc[]): SelectItem[] {
  return docs.map((doc) => ({ value: doc.meta.id, label: taskLine(doc) }));
}

/** Human priority label for the detail pane (`—` when unset). */
function priorityLabel(priority: string | null): string {
  if (priority === "high") return "!! high";
  if (priority === "medium") return "! medium";
  if (priority === "low") return "low";
  return "—";
}

/**
 * The selected task's detail pane (the right half of the two-pane board): its
 * title as a heading, the editable metadata as an aligned label/value block,
 * and a short preview of the body. A width-aware `LineBuilder` so long values wrap.
 */
export function taskDetail(doc: TaskDoc, blocking: readonly string[], fg: Fg): LineBuilder {
  const meta = doc.meta;
  const rows: Array<readonly [label: string, value: string]> = [
    ["status", meta.status],
    ["priority", priorityLabel(meta.priority)],
    ["assignee", meta.assignee !== null ? `@${meta.assignee}` : "—"],
    ["tags", meta.tags.length > 0 ? meta.tags.join(", ") : "—"],
    ["depends", meta.depends_on.length > 0 ? meta.depends_on.join(", ") : "—"],
    ["updated", meta.updated_at],
  ];
  if (blocking.length > 0) {
    rows.push(["blocked by", blocking.join(", ")]);
  }
  return (width: number): string[] => {
    const inner = Math.max(1, width);
    const out: string[] = [
      fg("dim", meta.id),
      fg("mdHeading", truncateToWidth(meta.title, inner, "…")),
    ];
    out.push("");
    const labelWidth = Math.min(12, Math.max(...rows.map(([label]) => label.length)));
    for (const [label, value] of rows) {
      const line = `${fg("muted", label.padEnd(labelWidth))}  ${fg(value === "—" ? "dim" : "text", value)}`;
      out.push(truncateToWidth(line, inner, "…"));
    }
    const body = doc.body.trim();
    if (body !== "") {
      out.push("");
      out.push(fg("dim", "-".repeat(inner)));
      for (const raw of body.split("\n").slice(0, DETAIL_BODY_LINES)) {
        if (raw.trim() === "") out.push("");
        else out.push(fg("text", truncateToWidth(raw, inner, "…")));
      }
    }
    return out;
  };
}

/**
 * The board component: a `SelectList` (Enter → show) wrapped so
 * `c`/`e`/`m`/`a` resolve create/edit/move/assign instead. With `details`,
 * renders two panes (list + hovered task's detail) via `hstack`.
 */
export function createTaskBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (action: BoardAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  framed: boolean = false,
): Component {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => {
    done({ kind: "show", id: item.value });
  };
  list.onCancel = (): void => {
    done(undefined);
  };
  return {
    render(width: number): string[] {
      if (items.length === 0) {
        const empty = "no tasks yet — press c to create one";
        return clampLines(framed ? [empty] : [empty, BOARD_HINT], width);
      }
      const selected = list.getSelectedItem();
      const detail = selected === null ? undefined : details?.get(selected.value);
      const lines =
        detail === undefined
          ? [...list.render(width)]
          : renderColumns((childWidth) => list.render(childWidth), detail, width);
      if (!framed) lines.push(BOARD_HINT);
      return clampLines(lines, width);
    },
    handleInput(data: string): void {
      if (data === "c") {
        done({ kind: "create" });
        return;
      }
      if (data === "e" || data === "m" || data === "a") {
        const item = list.getSelectedItem();
        if (item !== null) {
          const kind = data === "e" ? "edit" : data === "m" ? "move" : "assign";
          done({ kind, id: item.value });
        }
        return;
      }
      list.handleInput(data);
    },
    invalidate(): void {
      list.invalidate();
    },
  };
}

const PRIORITY_ITEMS: SelectItem[] = [
  { value: "high", label: "!! high" },
  { value: "medium", label: "! medium" },
  { value: "low", label: "low" },
  { value: "none", label: "none" },
];

const EDIT_FIELDS: SelectItem[] = [
  { value: "title", label: "title" },
  { value: "description", label: "description" },
  { value: "priority", label: "priority" },
  { value: "tags", label: "tags" },
  { value: "status", label: "status" },
  { value: "assignee", label: "assignee" },
];

function statusItems(store: TaskStore): SelectItem[] {
  return store.config.statuses.map((status) => ({ value: status, label: status }));
}

/**
 * One centered free-text entry — the drill-in replacement for the anchored
 * `ctx.ui.input` (off-center from the centered board it drills in from).
 * Same contract: resolves the typed value, or undefined on Esc.
 */
async function askInput(
  ctx: ExtensionCommandContext,
  title: string,
  placeholder?: string,
): Promise<string | undefined> {
  return mountBoard(
    ctx,
    (done, host) => {
      const input = new Input();
      input.focused = true;
      input.onSubmit = (value): void => {
        done(value);
      };
      input.onEscape = (): void => {
        done(undefined);
      };
      return {
        render: (width): string[] => {
          const lines = input.render(width);
          if (placeholder === undefined || input.getValue() !== "") return lines;
          return [...lines, host.fg("dim", placeholder)];
        },
        invalidate: (): void => {
          input.invalidate();
        },
        handleInput: (data): void => {
          input.handleInput(data);
        },
      };
    },
    {
      title,
      legend: (): string[] => ["enter submit · q/esc cancel"],
      cancelValue: (): undefined => undefined,
      dialog: async (): Promise<string | undefined> => ctx.ui.input(title, placeholder),
    },
  );
}

/**
 * Inline-edit flow for one task: a field submenu, then a picker for closed
 * sets or a centered `askInput` for free text. Esc anywhere leaves the task
 * untouched; blank input is a no-op except the documented blank-clears cases.
 */
async function editTask(store: TaskStore, ctx: ExtensionCommandContext, id: string): Promise<void> {
  const field = await pickValue(ctx, EDIT_FIELDS, undefined, "edit task");
  if (field === undefined) return;
  try {
    const doc = readTask(store, id);
    switch (field) {
      case "title": {
        const title = (await askInput(ctx, `New title for ${id}`, doc.meta.title))?.trim();
        if (title === undefined || title === "") return;
        updateTask(store, id, { title });
        break;
      }
      case "description": {
        const text = (await askInput(ctx, `Description for ${id} (replaces body)`))?.trim();
        if (text === undefined || text === "") return;
        updateTask(store, id, { body: `\n${text}\n` });
        break;
      }
      case "priority": {
        const priority = await pickValue(ctx, PRIORITY_ITEMS, undefined, "priority");
        if (priority === undefined) return;
        updateTask(store, id, { priority: priority === "none" ? null : priority });
        break;
      }
      case "tags": {
        const raw = await askInput(
          ctx,
          `Tags for ${id} (comma-separated, blank = clear)`,
          doc.meta.tags.join(","),
        );
        if (raw === undefined) return;
        const tags = raw
          .split(",")
          .map((tag) => tag.trim())
          .filter((tag) => tag !== "");
        updateTask(store, id, { tags });
        break;
      }
      case "status": {
        const status = await pickValue(ctx, statusItems(store), undefined, "status");
        if (status === undefined) return;
        moveTask(store, id, status);
        break;
      }
      case "assignee": {
        const name = (await askInput(ctx, `Assign ${id} to (blank = unassign)`))?.trim();
        if (name === undefined) return;
        assignTask(store, id, name === "" ? null : name);
        break;
      }
      default:
        return;
    }
    ctx.ui.notify(`tasks: ${id} ${field} updated`, "info");
  } catch (error) {
    ctx.ui.notify((error as Error).message, "warning");
  }
}

/**
 * Bare `/tasks` (interactive): open the board, loop until Esc. Enter shows a
 * task's full detail; `c`/`e`/`m`/`a` create/edit/move/assign then refresh
 * the rows in place.
 */
async function runBoard(store: TaskStore, ctx: ExtensionCommandContext): Promise<void> {
  for (;;) {
    const action = await mountBoard<BoardAction | undefined>(
      ctx,
      (done, host) => {
        const docs = listTasks(store);
        const terminal = terminalStatus(store);
        const details = new Map<string, LineBuilder>();
        for (const doc of docs) {
          details.set(doc.meta.id, taskDetail(doc, blockingDeps(doc, docs, terminal), host.fg));
        }
        return createTaskBoard(buildTaskRows(docs), getSelectListTheme(), done, details, true);
      },
      {
        title: "tasks",
        legend: () => [BOARD_HINT],
        cancelValue: (): undefined => undefined,
      },
    );
    if (action === undefined) return;
    if (action.kind === "show") {
      try {
        ctx.ui.notify(showTask(store, action.id), "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
      continue;
    }
    if (action.kind === "create") {
      const title = (await askInput(ctx, "New task title"))?.trim();
      if (title === undefined || title === "") continue;
      const priority = await pickValue(ctx, PRIORITY_ITEMS, undefined, "priority");
      if (priority === undefined) continue;
      try {
        const doc = createTask(store, {
          title,
          ...(priority === "none" ? {} : { priority }),
        });
        ctx.ui.notify(`tasks: ${doc.meta.id} created`, "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
      continue;
    }
    if (action.kind === "edit") {
      await editTask(store, ctx, action.id);
      continue;
    }
    if (action.kind === "move") {
      const status = await pickValue(ctx, statusItems(store), undefined, "status");
      if (status === undefined) continue;
      try {
        moveTask(store, action.id, status);
        ctx.ui.notify(`tasks: ${action.id} → ${status}`, "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
      continue;
    }
    const name = (await askInput(ctx, `Assign ${action.id} to (blank = unassign)`))?.trim();
    if (name === undefined) continue;
    try {
      const doc = assignTask(store, action.id, name === "" ? null : name);
      ctx.ui.notify(
        name === "" ? `tasks: ${doc.meta.id} unassigned` : `tasks: ${doc.meta.id} → @${name}`,
        "info",
      );
    } catch (error) {
      ctx.ui.notify((error as Error).message, "warning");
    }
  }
}

/** Render the Kanban to a plain-text block (non-TUI `/tasks board` and headless dumps). */
function boardText(store: TaskStore): string {
  return renderKanban(buildBoard(store), 80, PLAIN_STYLE).join("\n");
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    name: "tasks",
    label: "Tasks",
    description:
      "Markdown task store (repo-agnostic: in-repo tasks/ or .ordna source if present, else a " +
      "per-repo store under ~/.sypi). tasks op:list|show|create|move|assign|commit|reconcile. Ids " +
      "are prefix-agnostic (T-/MEM-/J-…); blocked tasks (unmet depends_on) are hidden from list. " +
      "reconcile flags tasks shipped-but-open (in git log) or diverged from the committed board. " +
      "Use /tasks board for the human Kanban.",
    parameters: taskParameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      try {
        const store = openStore(ctx.cwd);
        const text = runTaskOperation(store, params);
        return { content: [{ type: "text", text }], details: { op: params.op } };
      } catch (error) {
        return {
          content: [{ type: "text", text: (error as Error).message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });

  pi.registerCommand("tasks", {
    description: "markdown tasks: /tasks board|list|show|create|move|assign|commit",
    handler: async (args, ctx): Promise<void> => {
      const tokens = args
        .trim()
        .split(/\s+/)
        .filter((token) => token !== "");
      const [sub, ...rest] = tokens;
      if (sub === "help") {
        ctx.ui.notify(TASKS_USAGE, "info");
        return;
      }
      if (sub === "board") {
        // The read-only themed Kanban; plain text when headless.
        try {
          const store = openStore(ctx.cwd);
          if (ctx.mode !== "tui" || !ctx.hasUI) {
            ctx.ui.notify(boardText(store), "info");
            return;
          }
          // Mount CENTERED: the Kanban floats in a framed card. The style
          // is bound inside the factory (`boundTheme` — never a bare `theme.fg`),
          // and the `esc close` legend is drawn by the frame's bottom rule.
          const data = buildBoard(store);
          await mountBoard<void>(
            ctx,
            (done, host) => {
              const style: BoardStyle = { fg: host.fg, bold: host.bold };
              return createTaskKanban(data, style, () => done(undefined));
            },
            {
              title: "board",
              legend: () => [KANBAN_HINT],
              cancelValue: (): void => undefined,
            },
          );
        } catch (error) {
          ctx.ui.notify((error as Error).message, "warning");
        }
        return;
      }
      if (sub === undefined) {
        if (!ctx.hasUI) {
          ctx.ui.notify(TASKS_USAGE, "info");
          return;
        }
        try {
          await runBoard(openStore(ctx.cwd), ctx);
        } catch (error) {
          ctx.ui.notify((error as Error).message, "warning");
        }
        return;
      }
      try {
        const params = taskCommandParams(sub, parseTaskArgs(rest));
        const store = openStore(ctx.cwd);
        ctx.ui.notify(runTaskOperation(store, params), "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
    },
  });
}
