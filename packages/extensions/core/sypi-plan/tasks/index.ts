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
  mountBoard,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  type Component,
  type CancelClaim,
  getKeybindings,
  type PointerIntent,
  type RenderContext,
  type SelectItem,
  type SelectListLayoutOptions,
  type SelectListTheme,
  type TuiInputLayer,
  clampLines,
  Input,
  SelectList,
  truncateToWidth,
  visibleWidth,
} from "@synthryn/sypi-tui";

import {
  type BoardStyle,
  createTaskKanban,
  KANBAN_HINT,
  PLAIN_STYLE,
  renderKanban,
} from "./board.ts";
import { parseTaskArgs, taskCommandParams, taskParameters, TASKS_USAGE } from "./command.ts";
import type { TaskDoc } from "./frontmatter.ts";
import { runTaskOperation, showTask, taskLine, type TaskOperationHost } from "./task-operations.ts";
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

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};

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

export type { TaskParams } from "./command.ts";
/** One row action the board resolves to (undefined = esc/cancel). */
export type BoardAction =
  | { kind: "show"; id: string }
  | { kind: "create" }
  | { kind: "edit"; id: string }
  | { kind: "move"; id: string }
  | { kind: "assign"; id: string };

/** Complete key legend for the task board; narrow boards wrap it by segment. */
const BOARD_LEGEND_SEGMENTS = [
  "↑↓/wheel focus",
  "enter/click show",
  "c create",
  "e edit",
  "m move",
  "a assign",
  "tab detail",
  "q/esc close",
] as const;
export const BOARD_HINT = BOARD_LEGEND_SEGMENTS.join(" · ");

const LIST_PANE_WIDTH = 34;
const DETAIL_BODY_LINES = 8;
const TASK_BOARD_SPLIT_MIN = 72;
const TASK_BOARD_DEFAULT_ROWS = 40;

export function taskBoardViewportRows(rows: number | undefined = process.stdout.rows): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) {
    return TASK_BOARD_DEFAULT_ROWS;
  }
  return Math.max(1, Math.floor(rows));
}

function wrapBoardLegend(width: number): string[] {
  const limit = Math.max(1, Math.floor(width));
  const lines: string[] = [];
  let current = "";
  for (const segment of BOARD_LEGEND_SEGMENTS) {
    const next = current === "" ? segment : `${current} · ${segment}`;
    if (current !== "" && visibleWidth(next) > limit) {
      lines.push(current);
      current = segment;
    } else {
      current = next;
    }
  }
  if (current !== "") lines.push(current);
  return lines.map((line) => truncateToWidth(line, limit, "…"));
}

interface TaskBoardOptions {
  readonly fullScreen?: boolean;
  readonly framed?: boolean;
  readonly requestRender?: () => void;
  readonly fg?: Fg;
}

type TaskBoardOptionsInput = boolean | TaskBoardOptions;

function taskBoardOptions(input: TaskBoardOptionsInput): TaskBoardOptions {
  return typeof input === "boolean" ? { framed: input } : input;
}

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
 * The task board owns the shared surface's cursor and row map. The selected
 * row expands into the detail pane; rendered regions keep hover, wheel, and
 * click on the same cursor path as arrow keys and Enter.
 */
export function createTaskBoard(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (action: BoardAction | undefined) => void,
  details?: ReadonlyMap<string, LineBuilder>,
  optionsInput: TaskBoardOptionsInput = {},
): Component {
  const options = taskBoardOptions(optionsInput);
  const fullScreen = options.fullScreen === true;
  const requestRender = options.requestRender ?? (() => undefined);
  const paint = options.fg ?? ((_color: ThemeColor, text: string): string => text);
  let selectedIndex = 0;
  let detailFocused = false;
  let closed = false;

  const finish = (action: BoardAction | undefined): void => {
    if (action === undefined) {
      if (closed) return;
      closed = true;
    }
    done(action);
  };
  const selectedItem = (): SelectItem | undefined => items[selectedIndex];
  const selectIndex = (index: number): void => {
    if (items.length === 0) return;
    const next = Math.max(0, Math.min(index, items.length - 1));
    if (next === selectedIndex) return;
    selectedIndex = next;
    requestRender();
  };
  const moveSelection = (delta: -1 | 1): void => {
    if (items.length === 0) return;
    const next = selectedIndex + delta;
    selectIndex(next < 0 ? items.length - 1 : next >= items.length ? 0 : next);
  };
  const activateSelected = (): void => {
    const item = selectedItem();
    if (item !== undefined) finish({ kind: "show", id: item.value });
  };
  const handlePointer = (index: number, intent: PointerIntent): void => {
    switch (intent.kind) {
      case "hover":
        selectIndex(index);
        return;
      case "activate": {
        const item = items[index];
        if (item !== undefined) {
          selectIndex(index);
          finish({ kind: "show", id: item.value });
        }
        return;
      }
      case "scroll":
        moveSelection(intent.delta);
        return;
      case "dismiss":
        finish(undefined);
        return;
      case "drag":
        return;
    }
  };
  const cancelClaim: CancelClaim = {
    rung: "focused-layer",
    isActive: () => !closed,
    settle: () => finish(undefined),
  };
  const inputLayer: TuiInputLayer = {
    pointerPolicy: "full",
    handleInput: (event): void => {
      if (event.type === "key") handleInput(event.data);
    },
  };

  function renderTaskList(
    width: number,
    budget: number,
    context: RenderContext | undefined,
  ): string[] {
    if (items.length === 0) {
      const empty = [
        paint("mdHeading", "no tasks yet"),
        paint("muted", "press c to create the first task"),
        paint("dim", "tasks stay in markdown files"),
      ].map((line) => truncateToWidth(line, width, "…"));
      context?.publish({
        id: "tasks-empty",
        column: 0,
        row: 1,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => {
          if (intent.kind === "activate") finish({ kind: "create" });
          else if (intent.kind === "dismiss") finish(undefined);
        },
      });
      return empty.slice(0, Math.max(1, budget));
    }

    const visibleBudget = Math.max(1, budget);
    const needsScroll = items.length > visibleBudget;
    const itemBudget = Math.max(1, needsScroll ? visibleBudget - 1 : visibleBudget);
    const start = Math.max(
      0,
      Math.min(selectedIndex - Math.floor(itemBudget / 2), items.length - itemBudget),
    );
    const lines: string[] = [];
    for (let index = start; index < Math.min(items.length, start + itemBudget); index += 1) {
      const item = items[index];
      if (item === undefined) continue;
      const selected = index === selectedIndex;
      const prefix = selected ? listTheme.selectedPrefix("→ ") : "  ";
      const label = truncateToWidth(item.label, Math.max(1, width - visibleWidth(prefix)), "…");
      const line = `${prefix}${label}`;
      lines.push(selected ? listTheme.selectedText(line) : line);
      const row = lines.length - 1;
      context?.publish({
        id: `task-${item.value}`,
        column: 0,
        row,
        width: Math.max(1, width),
        height: 1,
        handlePointer: (intent) => handlePointer(index, intent),
      });
    }
    if (needsScroll) lines.push(listTheme.scrollInfo(`  (${selectedIndex + 1}/${items.length})`));
    return lines;
  }

  function renderDetail(width: number, budget: number): string[] {
    const item = selectedItem();
    if (item === undefined) return [];
    const detail = details?.get(item.value);
    const raw = detail === undefined ? [item.label] : detail(width);
    return clampLines(raw, width).slice(0, Math.max(0, budget));
  }

  function renderBody(width: number, budget: number, context: RenderContext | undefined): string[] {
    if (items.length === 0) return renderTaskList(width, budget, context);
    if (width < TASK_BOARD_SPLIT_MIN) {
      const listBudget = Math.max(1, Math.floor(Math.max(1, budget - 1) / 2));
      const list = renderTaskList(width, listBudget, context);
      const detailBudget = Math.max(0, budget - list.length - 1);
      return [
        ...list,
        paint("dim", "-".repeat(Math.max(1, width))),
        ...renderDetail(width, detailBudget),
      ].slice(0, Math.max(1, budget));
    }

    const leftWidth = detailFocused
      ? Math.max(20, Math.floor(width * 0.28))
      : Math.min(LIST_PANE_WIDTH, Math.max(28, Math.floor(width * 0.35)));
    const gap = 3;
    const rightWidth = Math.max(1, width - leftWidth - gap);
    const left = renderTaskList(leftWidth, budget, context);
    const right = renderDetail(rightWidth, budget);
    const lines: string[] = [];
    for (let row = 0; row < Math.max(left.length, right.length); row += 1) {
      const leftLine = truncateToWidth(left[row] ?? "", leftWidth, "");
      const rightLine = truncateToWidth(right[row] ?? "", rightWidth, "");
      lines.push(
        `${leftLine}${" ".repeat(Math.max(0, leftWidth - visibleWidth(leftLine)))}${paint("dim", " │ ")}${rightLine}`,
      );
    }
    return lines.slice(0, Math.max(1, budget));
  }

  function renderLegend(width: number): string[] {
    if (!fullScreen && options.framed === true) return [];
    const lines = wrapBoardLegend(width);
    return fullScreen ? lines.map((line) => paint("muted", line)) : lines;
  }

  function renderSurface(width: number, rows: number, context?: RenderContext): string[] {
    const availableWidth = Math.max(1, Math.floor(width));
    const viewportRows = taskBoardViewportRows(rows);
    const legend = renderLegend(availableWidth);
    if (!fullScreen) {
      const listBudget = Math.max(0, viewportRows - legend.length);
      const body = listBudget === 0 ? [] : renderBody(availableWidth, listBudget, context);
      return clampLines([...body, ...legend], availableWidth).slice(0, viewportRows);
    }

    const item = selectedItem();
    const heading = paint("accent", "tasks");
    const status = paint(
      "dim",
      item === undefined
        ? "empty board"
        : `${items.length} task${items.length === 1 ? "" : "s"} · focus ${item.value}`,
    );
    const header = [truncateToWidth(`${heading}  ${status}`, availableWidth, "…"), ""];
    const bodyBudget = Math.max(0, viewportRows - header.length - legend.length - 1);
    const body =
      bodyBudget === 0
        ? []
        : renderBody(availableWidth, bodyBudget, context?.offset(header.length));
    const separator = body.length === 0 ? [] : [""];
    return clampLines([...header, ...body, ...separator, ...legend], availableWidth).slice(
      0,
      viewportRows,
    );
  }

  function handleInput(data: string): void {
    if (closed) return;
    const kb = getKeybindings();
    if (data === "q") {
      finish(undefined);
      return;
    }
    if (data === "\t" || data === "\x1b[Z") {
      detailFocused = !detailFocused;
      requestRender();
      return;
    }
    if (data === "c") {
      finish({ kind: "create" });
      return;
    }
    if (data === "e" || data === "m" || data === "a") {
      const item = selectedItem();
      if (item !== undefined) {
        const kind = data === "e" ? "edit" : data === "m" ? "move" : "assign";
        finish({ kind, id: item.value });
      }
      return;
    }
    if (kb.matches(data, "tui.select.cancel")) {
      finish(undefined);
      return;
    }
    if (kb.matches(data, "tui.select.up")) {
      moveSelection(-1);
      return;
    }
    if (kb.matches(data, "tui.select.down")) {
      moveSelection(1);
      return;
    }
    if (kb.matches(data, "tui.select.confirm")) activateSelected();
  }

  return {
    inputLayer,
    cancelClaim,
    render: (width, context) => renderSurface(width, taskBoardViewportRows(), context),
    renderViewport: (width, rows, context) => renderSurface(width, rows, context),
    handleInput,
    invalidate(): void {
      requestRender();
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
      // No `q` here: the surface is a text field, so `q` types a literal
      // character rather than closing anything.
      legend: (): string[] => ["enter submit · esc cancel"],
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

function buildInteractiveTaskBoard(
  store: TaskStore,
  done: (action: BoardAction | undefined) => void,
  requestRender: () => void,
  fg: Fg,
): Component {
  const docs = listTasks(store);
  const terminal = terminalStatus(store);
  const details = new Map<string, LineBuilder>();
  for (const doc of docs) {
    details.set(doc.meta.id, taskDetail(doc, blockingDeps(doc, docs, terminal), fg));
  }
  return createTaskBoard(buildTaskRows(docs), getSelectListTheme(), done, details, {
    fullScreen: true,
    requestRender,
    fg,
  });
}

/**
 * Bare `/tasks` (interactive): open the board, loop until Esc. Enter shows a
 * task's full detail; `c`/`e`/`m`/`a` create/edit/move/assign then refresh
 * the rows in place.
 */
async function runBoard(store: TaskStore, ctx: ExtensionCommandContext): Promise<void> {
  for (;;) {
    const action =
      typeof ctx.ui.runBoard === "function"
        ? (
            await ctx.ui.runBoard<BoardAction | undefined>({
              factory: (tui, theme, _keybindings, done) =>
                buildInteractiveTaskBoard(
                  store,
                  done,
                  () => tui.requestRender(),
                  (color, text) => theme.fg(color, text),
                ),
              frame: {
                title: "tasks",
                size: "fullscreen",
                legend: () => [BOARD_HINT],
                cancelValue: (): undefined => undefined,
              },
              dialog: async (): Promise<undefined> => undefined,
              headless: (): undefined => undefined,
            })
          ).value
        : await ctx.ui.custom<BoardAction | undefined>(
            (tui, theme, _keybindings, done) =>
              buildInteractiveTaskBoard(
                store,
                done,
                () => tui.requestRender(),
                (color, text) => theme.fg(color, text),
              ),
            { overlay: true },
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

/**
 * Render the Kanban to a plain-text block (non-TUI `/tasks board` and headless
 * dumps). No hint row: this text lands in a transcript, where no key is live.
 */
function boardText(store: TaskStore): string {
  return renderKanban(buildBoard(store), 80, PLAIN_STYLE, { hint: false }).join("\n");
}

/**
 * Bind the host seams a task op may need. Git runs through `api.exec`, so the
 * host owns and records the process; the confirm answers false when there is
 * no dialog-capable UI, because the tool is model-reachable and an
 * unattended run must not be read as a yes.
 */
function taskHost(
  api: ExtensionAPI,
  ctx: ExtensionContext | ExtensionCommandContext,
): TaskOperationHost {
  return {
    exec: (command, args, options) => api.exec(command, args, options),
    confirm: async (title, message) => (ctx.hasUI ? ctx.ui.confirm(title, message) : false),
  };
}

export default function (api: ExtensionAPI): void {
  api.registerTool({
    name: "tasks",
    label: "Tasks",
    description:
      "Shared markdown task board for approved /plan groups and standalone tasks " +
      "(repo-agnostic: in-repo tasks/ or .ordna source if present, else a per-repo store under " +
      "~/.sypi). Approved /plan steps keep a plan:<slug> tag. tasks " +
      "op:list|show|create|move|assign|commit|reconcile. Ids are prefix-agnostic " +
      "(T-/MEM-/J-…); blocked tasks (unmet depends_on) are hidden from list. reconcile flags " +
      "tasks shipped-but-open (in git log) or diverged from the committed board. Use /tasks board " +
      "for the human Kanban.",
    parameters: taskParameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      try {
        const store = openStore(ctx.cwd);
        const text = await runTaskOperation(store, params, taskHost(api, ctx));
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

  api.registerCommand("tasks", {
    description:
      "shared task board for /plan groups: /tasks board|list|show|create|move|assign|commit",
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
        ctx.ui.notify(await runTaskOperation(store, params, taskHost(api, ctx)), "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
    },
  });
}
