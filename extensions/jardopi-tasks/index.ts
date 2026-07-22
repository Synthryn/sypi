/**
 * jardopi-tasks — native markdown task store, in-pi.
 *
 * One `tasks` tool (op: list|show|create|move|assign|commit) plus one command:
 * `/tasks` — bare opens the editable board (Convention A: show/create/edit/
 * move/assign inline), `/tasks board` renders the themed read-only Kanban, and
 * the other subcommands keep the flag grammar. The store is repo-agnostic
 * (`store.ts`): it interops with an
 * existing in-repo `.ordna`/`tasks` source when present, else keeps per-repo
 * state under `~/.pi` — never forced into the tree (L3). Ids are prefix-
 * agnostic (T-/MEM-/J-…) and `depends_on` edges hide blocked tasks until their
 * dependencies clear. File format is byte-compatible with ordna.
 */
import { type Static, Type } from "typebox";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type { Component, SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import {
  BOARD_LAYOUT,
  BOARD_MAX_VISIBLE,
  boundTheme,
  clampLines,
  type Fg,
  hstack,
  keyValue,
  type KeyValueRow,
  type LineBuilder,
  mountBoard,
  pickValue,
  renderSpans,
  rule,
  span,
  wrapStyled,
} from "../../core/index.ts";
// Heavy tui component — type-only in the barrel (T-357); the value is deep-imported.
import { type FormStep, runForm } from "../../core/tui/form.ts";
import {
  type BoardStyle,
  createTaskKanban,
  KANBAN_HINT,
  PLAIN_STYLE,
  renderKanban,
} from "./board.ts";
import type { TaskDoc } from "./frontmatter.ts";
import {
  assignTask,
  blockingDeps,
  buildBoard,
  commitTasks,
  createTask,
  listTasks,
  moveTask,
  openStore,
  readTask,
  reconcile,
  type TaskStore,
  terminalStatus,
  updateTask,
  visibleTasks,
} from "./store.ts";

/** `T-032 doing !low @jarod Title` — one compact line per task. */
function line(doc: TaskDoc): string {
  const meta = doc.meta;
  const parts = [meta.id, meta.status];
  if (meta.priority !== null) parts.push(`!${meta.priority}`);
  if (meta.assignee !== null) parts.push(`@${meta.assignee}`);
  parts.push(meta.title);
  return parts.join(" ");
}

function showTask(store: TaskStore, id: string): string {
  const doc = readTask(store, id);
  const meta = doc.meta;
  const blocking = blockingDeps(doc, listTasks(store), terminalStatus(store));
  const blockedLine = blocking.length > 0 ? `\nblocked by: ${blocking.join(", ")}` : "";
  const header =
    `${line(doc)}\n` +
    `tags:${meta.tags.join(",") || "-"} deps:${meta.depends_on.join(",") || "-"} ` +
    `${meta.created_at}→${meta.updated_at}${blockedLine}`;
  const body = doc.body.trim();
  return body === "" ? header : `${header}\n\n${body}`;
}

interface ListFilter {
  status?: string;
  assignee?: string;
  tag?: string;
}

function listLines(store: TaskStore, filter: ListFilter): string {
  const { docs, blocked, skipped } = visibleTasks(store);
  const matched = docs.filter(
    (doc) =>
      (filter.status === undefined || doc.meta.status === filter.status) &&
      (filter.assignee === undefined || doc.meta.assignee === filter.assignee) &&
      (filter.tag === undefined || doc.meta.tags.includes(filter.tag)),
  );
  const lines = [matched.length === 0 ? "no tasks" : matched.map(line).join("\n")];
  if (blocked.length > 0) lines.push(`(${blocked.length} blocked, hidden until deps clear)`);
  if (skipped.length > 0) {
    lines.push(
      `skipped ${skipped.length} unreadable file(s): ${skipped.map((s) => s.file).join(", ")}`,
    );
  }
  return lines.join("\n");
}

/** Reconcile the board against git ground truth — stale + divergent tasks. */
function reconcileLines(store: TaskStore): string {
  const { stale, divergent } = reconcile(store);
  if (stale.length === 0 && divergent.length === 0) {
    return "board reconciled — no stale or divergent tasks";
  }
  const lines: string[] = [];
  if (stale.length > 0) {
    lines.push(
      "maybe stale (advisory — open task's id appears in a commit subject; " +
        "may be shipped-but-open or still in-progress, verify the subject):",
    );
    for (const flag of stale) lines.push(`  ${flag.id} ${flag.status} → ${flag.subject}`);
  }
  if (divergent.length > 0) {
    lines.push("divergent (.md status is truth; committed board lags):");
    for (const flag of divergent) {
      lines.push(`  ${flag.id} ${flag.status} (committed: ${flag.committed})`);
    }
  }
  return lines.join("\n");
}

const parameters = Type.Object({
  op: Type.Union(
    [
      Type.Literal("list"),
      Type.Literal("show"),
      Type.Literal("create"),
      Type.Literal("move"),
      Type.Literal("assign"),
      Type.Literal("commit"),
      Type.Literal("reconcile"),
    ],
    {
      description:
        "list: compact task list (filter with status/assignee/tag) · show: full task by id · " +
        "create: new task from title · move: set a task's status · assign: set/clear assignee · " +
        "commit: git-commit the tasks dir · reconcile: flag tasks shipped-but-open or " +
        "diverged from the committed board (zero-LLM, git-based)",
    },
  ),
  id: Type.Optional(Type.String({ description: "task id, e.g. T-032 or 32 (show/move/assign)" })),
  title: Type.Optional(Type.String({ description: "task title (create)" })),
  status: Type.Optional(
    Type.String({ description: "create: initial status · move: target status · list: filter" }),
  ),
  priority: Type.Optional(
    Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")], {
      description: "create priority",
    }),
  ),
  assignee: Type.Optional(Type.String({ description: "create assignee · list: filter" })),
  tags: Type.Optional(
    Type.Array(Type.String(), { description: "create tags · list: filter (first)" }),
  ),
  dependsOn: Type.Optional(Type.Array(Type.String(), { description: "create dependency ids" })),
  name: Type.Optional(Type.String({ description: "assign: assignee name (omit to unassign)" })),
  message: Type.Optional(Type.String({ description: "commit message" })),
});

type Params = Static<typeof parameters>;

/** Run one op against the store, returning compact text. Throws Error on bad input. */
function runOp(store: TaskStore, params: Params): string {
  switch (params.op) {
    case "list":
      return listLines(store, {
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.assignee !== undefined ? { assignee: params.assignee } : {}),
        ...(params.tags?.[0] !== undefined ? { tag: params.tags[0] } : {}),
      });
    case "show": {
      if (params.id === undefined) throw new Error("op:show requires id");
      return showTask(store, params.id);
    }
    case "create": {
      const title = params.title?.trim();
      if (title === undefined || title === "") throw new Error("op:create requires title");
      const doc = createTask(store, {
        title,
        ...(params.status !== undefined ? { status: params.status } : {}),
        ...(params.priority !== undefined ? { priority: params.priority } : {}),
        ...(params.assignee !== undefined ? { assignee: params.assignee } : {}),
        ...(params.tags !== undefined ? { tags: params.tags } : {}),
        ...(params.dependsOn !== undefined ? { dependsOn: params.dependsOn } : {}),
      });
      return `${doc.meta.id} created`;
    }
    case "move": {
      if (params.id === undefined || params.status === undefined) {
        throw new Error("op:move requires id and status");
      }
      return `${moveTask(store, params.id, params.status).meta.id} → ${params.status}`;
    }
    case "assign": {
      if (params.id === undefined) throw new Error("op:assign requires id");
      const doc = assignTask(store, params.id, params.name ?? null);
      return params.name === undefined
        ? `${doc.meta.id} unassigned`
        : `${doc.meta.id} → @${params.name}`;
    }
    case "commit":
      return commitTasks(store, params.message);
    case "reconcile":
      return reconcileLines(store);
  }
}

// ── /tasks board (Convention-A board-on-enter) ──────────────────────────────

/** One row action the board resolves to (undefined = esc/cancel). */
export type BoardAction =
  | { kind: "show"; id: string }
  | { kind: "create" }
  | { kind: "edit"; id: string }
  | { kind: "move"; id: string }
  | { kind: "assign"; id: string };

/** One-line key legend — drawn on the centered frame's bottom rule. */
export const BOARD_HINT = "enter show · c create · e edit · m move · a assign · q/esc close";

/** Fixed width of the task-list pane; the detail pane grows into the rest. */
const LIST_PANE_WIDTH = 34;
/** Below this content width the two panes stack (list over detail) at full width. */
const TWO_PANE_COLLAPSE = 62;
/** How many body lines the detail pane previews before it stops. */
const DETAIL_BODY_LINES = 8;

/** Board rows from the store's current tasks: value=id, label=the compact `line()` format. */
export function buildTaskRows(docs: readonly TaskDoc[]): SelectItem[] {
  return docs.map((doc) => ({ value: doc.meta.id, label: line(doc) }));
}

/** Human priority label for the detail pane (`—` when unset). */
function priorityLabel(priority: string | null): string {
  if (priority === "high") return "!! high";
  if (priority === "medium") return "! medium";
  if (priority === "low") return "low";
  return "—";
}

/** The dim em-dash an empty detail field renders (shared, immutable). */
const EMPTY_FIELD = span("dim", "—");

/**
 * The selected task's detail pane (the right half of the two-pane board): its
 * title as a heading, the editable metadata as an aligned label/value block
 * (status · priority · assignee · tags · depends · updated, plus a blocked-by
 * row when deps are pending), and a short preview of the body. A width-aware
 * `LineBuilder` so long values wrap in place; every run is painted through the
 * bound `fg` (never a bare `theme.fg`).
 */
export function taskDetail(doc: TaskDoc, blocking: readonly string[], fg: Fg): LineBuilder {
  const meta = doc.meta;
  const rows: KeyValueRow[] = [
    { label: span("muted", "status"), value: span("text", meta.status) },
    { label: span("muted", "priority"), value: span("text", priorityLabel(meta.priority)) },
    {
      label: span("muted", "assignee"),
      value: meta.assignee !== null ? span("text", `@${meta.assignee}`) : EMPTY_FIELD,
    },
    {
      label: span("muted", "tags"),
      value: meta.tags.length > 0 ? span("text", meta.tags.join(", ")) : EMPTY_FIELD,
    },
    {
      label: span("muted", "depends"),
      value: meta.depends_on.length > 0 ? span("text", meta.depends_on.join(", ")) : EMPTY_FIELD,
    },
    { label: span("muted", "updated"), value: span("dim", meta.updated_at) },
  ];
  if (blocking.length > 0) {
    rows.push({ label: span("muted", "blocked by"), value: span("text", blocking.join(", ")) });
  }
  return (width: number): string[] => {
    const inner = Math.max(1, width);
    const out: string[] = [renderSpans(span("dim", meta.id), fg)];
    out.push(...wrapStyled(span("mdHeading", meta.title), inner, fg));
    out.push("");
    out.push(...keyValue(rows, fg, { gap: 2 })(inner));
    const body = doc.body.trim();
    if (body !== "") {
      out.push("");
      out.push(fg("dim", rule()(inner)[0] ?? ""));
      for (const raw of body.split("\n").slice(0, DETAIL_BODY_LINES)) {
        if (raw.trim() === "") out.push("");
        else out.push(...wrapStyled(span("text", raw), inner, fg));
      }
    }
    return out;
  };
}

/**
 * The board component: a `SelectList` (Enter → show the hovered task) wrapped so
 * `c` / `e` / `m` / `a` resolve create / edit / move / assign instead — every
 * other key (arrows, enter, esc) delegates to the list. Mirrors `/agents`'s
 * picker (`jardopi-subagents/index.ts`'s `createAgentPicker`).
 *
 * When `details` is supplied the board renders **two panes** — the task list on
 * the left, the hovered task's detail (`taskDetail`) on the right — via `hstack`,
 * which collapses to a vertical stack below {@link TWO_PANE_COLLAPSE} columns.
 * `framed` (centered mount) drops the inline hint: the frame draws the legend on
 * its bottom rule. Without `details` (headless / empty), it renders the plain
 * list + hint exactly as before.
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
          : hstack(
              [
                { child: (w) => list.render(w), size: LIST_PANE_WIDTH },
                { child: (w) => detail(w), size: "grow" },
              ],
              { gap: 3, collapseBelow: TWO_PANE_COLLAPSE },
            )(width);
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

/** Priority picker rows — "none" clears (maps to null). */
const PRIORITY_ITEMS: SelectItem[] = [
  { value: "high", label: "!! high" },
  { value: "medium", label: "! medium" },
  { value: "low", label: "low" },
  { value: "none", label: "none" },
];

/** The board's edit submenu — one row per editable task field. */
const EDIT_FIELDS: SelectItem[] = [
  { value: "title", label: "title" },
  { value: "description", label: "description" },
  { value: "priority", label: "priority" },
  { value: "tags", label: "tags" },
  { value: "status", label: "status" },
  { value: "assignee", label: "assignee" },
];

/** Status picker rows straight from the store's configured statuses. */
function statusItems(store: TaskStore): SelectItem[] {
  return store.config.statuses.map((status) => ({ value: status, label: status }));
}

/**
 * One centered free-text entry — the drill-in replacement for the Pi-native
 * `ctx.ui.input` (which pops anchored, off-center from the centered board it
 * drills in from). Same contract: resolves the typed value, or `undefined`
 * on Esc (matching `ctx.ui.input`'s cancel signal).
 */
async function askInput(
  ctx: ExtensionCommandContext,
  title: string,
  placeholder?: string,
): Promise<string | undefined> {
  const step: FormStep =
    placeholder === undefined
      ? { kind: "input", key: "value", title }
      : { kind: "input", key: "value", title, placeholder };
  const result = await runForm(ctx, [step], undefined, "centered");
  return result.aborted ? undefined : result.values["value"];
}

/**
 * Inline-edit flow for one task (`e` on the board): a field submenu, then a
 * picker for closed sets (priority/status) or a centered `askInput` for free
 * text (title/description/tags/assignee). Esc anywhere leaves the task
 * untouched; blank input is a no-op except the documented blank-clears cases
 * (tags, assignee).
 */
async function editTask(store: TaskStore, ctx: ExtensionCommandContext, id: string): Promise<void> {
  const field = await pickValue(ctx, EDIT_FIELDS, undefined, "centered");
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
        const priority = await pickValue(ctx, PRIORITY_ITEMS, undefined, "centered");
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
        const status = await pickValue(ctx, statusItems(store), undefined, "centered");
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
    ctx.ui.notify(`${id} ${field} updated`, "info");
  } catch (error) {
    ctx.ui.notify((error as Error).message, "warning");
  }
}

/**
 * Bare `/tasks` (interactive): open the board, loop until Esc. Enter shows a
 * task's full detail; `c`/`e`/`m`/`a` create/edit/move/assign then refresh the
 * rows in place (re-fetching `listTasks`), matching the `/agents`
 * board-on-enter convention (`overlay:false` anchors in place of the editor).
 */
async function runBoard(store: TaskStore, ctx: ExtensionCommandContext): Promise<void> {
  for (;;) {
    // Mount CENTERED: the list + selected-task detail float in a framed
    // card over the transcript. The detail builders are resolved inside the mount
    // factory so `ctx.ui.theme` is the live theme there (the seam a stubbed
    // `ui.custom` never reaches); `framed:true` drops the inline hint — the frame
    // draws the legend on its bottom rule. On a host without overlay support,
    // `mountBoard` transparently falls back to the anchored mount.
    const action = await mountBoard<BoardAction | undefined>(
      ctx,
      (done) => {
        const docs = listTasks(store);
        const fg = boundTheme(ctx.ui.theme).fg;
        const terminal = terminalStatus(store);
        const details = new Map<string, LineBuilder>();
        for (const doc of docs) {
          details.set(doc.meta.id, taskDetail(doc, blockingDeps(doc, docs, terminal), fg));
        }
        return createTaskBoard(buildTaskRows(docs), getSelectListTheme(), done, details, true);
      },
      { height: "centered", title: "tasks", legend: () => [BOARD_HINT] },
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
      // Capture title + priority; Esc on the priority picker aborts the create.
      const title = (await askInput(ctx, "New task title"))?.trim();
      if (title === undefined || title === "") continue;
      const priority = await pickValue(ctx, PRIORITY_ITEMS, undefined, "centered");
      if (priority === undefined) continue;
      try {
        const doc = createTask(store, {
          title,
          ...(priority === "none" ? {} : { priority }),
        });
        ctx.ui.notify(`${doc.meta.id} created`, "info");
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
      const status = await pickValue(ctx, statusItems(store), undefined, "centered");
      if (status === undefined) continue;
      try {
        moveTask(store, action.id, status);
        ctx.ui.notify(`${action.id} → ${status}`, "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
      continue;
    }
    // action.kind === "assign" — empty input unassigns (matches commandParams'
    // assign semantics, index.ts:230-234).
    const name = (await askInput(ctx, `Assign ${action.id} to (blank = unassign)`))?.trim();
    if (name === undefined) continue;
    try {
      const doc = assignTask(store, action.id, name === "" ? null : name);
      ctx.ui.notify(
        name === "" ? `${doc.meta.id} unassigned` : `${doc.meta.id} → @${name}`,
        "info",
      );
    } catch (error) {
      ctx.ui.notify((error as Error).message, "warning");
    }
  }
}

// ── command arg parsing (ports the retired CLI's flag grammar) ──────────────
const VALUE_FLAGS: Record<string, string> = {
  "-s": "-s",
  "--status": "-s",
  "-a": "-a",
  "--assignee": "-a",
  "-p": "-p",
  "--priority": "-p",
  "-m": "-m",
  "--message": "-m",
  "-t": "-t",
  "--tag": "-t",
  "-d": "-d",
  "--depends-on": "-d",
};
const MULTI_FLAGS = new Set(["-t", "-d"]);

interface ParsedArgs {
  positional: string[];
  single: Map<string, string>;
  multi: Map<string, string[]>;
}

function parseArgs(tokens: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = { positional: [], single: new Map(), multi: new Map() };
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const flag = VALUE_FLAGS[token];
    if (flag === undefined) {
      if (token.startsWith("-")) throw new Error(`unknown flag "${token}"`);
      parsed.positional.push(token);
      continue;
    }
    index += 1;
    const value = tokens[index];
    if (value === undefined) throw new Error(`flag ${token} needs a value`);
    if (MULTI_FLAGS.has(flag)) parsed.multi.set(flag, [...(parsed.multi.get(flag) ?? []), value]);
    else parsed.single.set(flag, value);
  }
  return parsed;
}

const PRIORITIES = new Set(["high", "medium", "low"]);

/** Map a parsed `/tasks` invocation to tool Params. Throws Error on misuse. */
function commandParams(sub: string, args: ParsedArgs): Params {
  const status = args.single.get("-s");
  const assignee = args.single.get("-a");
  const tags = args.multi.get("-t");
  const dependsOn = args.multi.get("-d");
  switch (sub) {
    case "list":
    case "ls":
      return {
        op: "list",
        ...(status !== undefined ? { status } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(tags !== undefined ? { tags } : {}),
      };
    case "show": {
      const id = args.positional[0];
      if (id === undefined) throw new Error("usage: /tasks show <id>");
      return { op: "show", id };
    }
    case "create": {
      const title = args.positional.join(" ").trim();
      if (title === "") throw new Error("usage: /tasks create <title…>");
      const priority = args.single.get("-p");
      if (priority !== undefined && !PRIORITIES.has(priority)) {
        throw new Error(`invalid priority "${priority}" (high | medium | low)`);
      }
      return {
        op: "create",
        title,
        ...(status !== undefined ? { status } : {}),
        // Narrowed to the literal union by the PRIORITIES membership check above.
        ...(priority !== undefined ? { priority: priority as "high" | "medium" | "low" } : {}),
        ...(assignee !== undefined ? { assignee } : {}),
        ...(tags !== undefined ? { tags } : {}),
        ...(dependsOn !== undefined ? { dependsOn } : {}),
      };
    }
    case "move": {
      const [id, target] = args.positional;
      if (id === undefined || target === undefined)
        throw new Error("usage: /tasks move <id> <status>");
      return { op: "move", id, status: target };
    }
    case "assign": {
      const [id, name] = args.positional;
      if (id === undefined) throw new Error("usage: /tasks assign <id> [name]");
      return { op: "assign", id, ...(name !== undefined ? { name } : {}) };
    }
    case "commit": {
      const message = args.single.get("-m");
      return { op: "commit", ...(message !== undefined ? { message } : {}) };
    }
    case "reconcile":
      return { op: "reconcile" };
    default:
      throw new Error(
        `unknown subcommand "${sub}" (board | list | show | create | move | assign | commit | reconcile)`,
      );
  }
}

const USAGE =
  "markdown tasks (in-repo source if present, else per-repo ~/.pi store). " +
  "/tasks — editable board · /tasks board — read-only Kanban · " +
  "/tasks list [-s status] [-a assignee] [-t tag] · /tasks show <id> · " +
  "/tasks create <title…> [-p prio] [-s status] [-a name] [-t tag]… [-d id]… · " +
  "/tasks move <id> <status> · /tasks assign <id> [name] · /tasks commit [-m msg] · " +
  "/tasks reconcile";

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
      "per-repo store under ~/.pi). tasks op:list|show|create|move|assign|commit|reconcile. Ids " +
      "are prefix-agnostic (T-/MEM-/J-…); blocked tasks (unmet depends_on) are hidden from list. " +
      "reconcile flags tasks shipped-but-open (in git log) or diverged from the committed board. " +
      "Use /tasks board for the human Kanban.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      try {
        const store = openStore(ctx.cwd);
        const text = runOp(store, params);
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
        ctx.ui.notify(USAGE, "info");
        return;
      }
      if (sub === "board") {
        // The read-only themed Kanban (formerly /board); plain text when headless.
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
            (done) => {
              const bound = boundTheme(ctx.ui.theme);
              const style: BoardStyle = { fg: bound.fg, bold: bound.bold };
              return createTaskKanban(data, style, () => done(undefined));
            },
            { height: "centered", title: "board", legend: () => [KANBAN_HINT] },
          );
        } catch (error) {
          ctx.ui.notify((error as Error).message, "warning");
        }
        return;
      }
      if (sub === undefined) {
        if (!ctx.hasUI) {
          ctx.ui.notify(USAGE, "info");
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
        const params = commandParams(sub, parseArgs(rest));
        const store = openStore(ctx.cwd);
        ctx.ui.notify(runOp(store, params), "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
      }
    },
  });
}
