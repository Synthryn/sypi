import { getSelectListTheme, mountBoard } from "@synthryn/sypi-coding-agent/extension-api";
import { Input, SelectList } from "@synthryn/sypi-tui";
import {
  assignTask,
  blockingDeps,
  createTask,
  listTasks,
  moveTask,
  readTask,
  terminalStatus,
  updateTask,
} from "./store.js";
import { showTask } from "./task-operations.js";
import { BOARD_HINT, buildTaskRows, createTaskBoard, taskDetail } from "./index.js";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};
const PRIORITY_ITEMS = [
  { value: "high", label: "!! high" },
  { value: "medium", label: "! medium" },
  { value: "low", label: "low" },
  { value: "none", label: "none" },
];
const EDIT_FIELDS = [
  { value: "title", label: "title" },
  { value: "description", label: "description" },
  { value: "priority", label: "priority" },
  { value: "tags", label: "tags" },
  { value: "status", label: "status" },
  { value: "assignee", label: "assignee" },
];
function statusItems(store) {
  return store.config.statuses.map((status) => ({ value: status, label: status }));
}
async function pickValue(ctx, items, listTheme = getSelectListTheme(), title) {
  return mountBoard(
    ctx,
    (done) => {
      const list = new SelectList([...items], BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
      list.onSelect = (item) => {
        done(item.value);
      };
      list.onCancel = () => {
        done(undefined);
      };
      return list;
    },
    {
      title,
      cancelValue: () => undefined,
      dialog: async () => {
        const label = await ctx.ui.select(
          title,
          items.map((item) => item.label),
        );
        return items.find((item) => item.label === label)?.value;
      },
    },
  );
}
/**
 * One centered free-text entry — the drill-in replacement for the anchored
 * `ctx.ui.input` (off-center from the centered board it drills in from).
 * Same contract: resolves the typed value, or undefined on Esc.
 */
async function askInput(ctx, title, placeholder) {
  return mountBoard(
    ctx,
    (done, host) => {
      const input = new Input();
      input.focused = true;
      input.onSubmit = (value) => {
        done(value);
      };
      input.onEscape = () => {
        done(undefined);
      };
      return {
        render: (width) => {
          const lines = input.render(width);
          if (placeholder === undefined || input.getValue() !== "") return lines;
          return [...lines, host.fg("dim", placeholder)];
        },
        invalidate: () => {
          input.invalidate();
        },
        handleInput: (data) => {
          input.handleInput(data);
        },
      };
    },
    {
      title,
      // No `q` here: the surface is a text field, so `q` types a literal
      // character rather than closing anything.
      legend: () => ["enter submit · esc cancel"],
      cancelValue: () => undefined,
      dialog: async () => ctx.ui.input(title, placeholder),
    },
  );
}
/**
 * Inline-edit flow for one task: a field submenu, then a picker for closed
 * sets or a centered `askInput` for free text. Esc anywhere leaves the task
 * untouched; blank input is a no-op except the documented blank-clears cases.
 */
async function editTask(store, ctx, id) {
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
    ctx.ui.notify(error.message, "warning");
  }
}
function buildInteractiveTaskBoard(store, done, requestRender, fg) {
  const docs = listTasks(store);
  const terminal = terminalStatus(store);
  const details = new Map();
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
 * task's full detail; `c`/`e`/`m`/`a` create/edit/move/assign then refresh the
 * rows in place.
 */
export async function runBoard(store, ctx) {
  for (;;) {
    const action =
      typeof ctx.ui.runBoard === "function"
        ? (
            await ctx.ui.runBoard({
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
                cancelValue: () => undefined,
              },
              dialog: async () => undefined,
              headless: () => undefined,
            })
          ).value
        : await ctx.ui.custom(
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
        ctx.ui.notify(error.message, "warning");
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
        ctx.ui.notify(error.message, "warning");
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
        ctx.ui.notify(error.message, "warning");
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
      ctx.ui.notify(error.message, "warning");
    }
  }
}
