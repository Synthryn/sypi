import {
  Form,
  SearchablePicker,
  createFormTheme,
  createPickerTheme,
  legend,
  mountBoard,
  modalComponent,
  modalOverlayOptions,
} from "@synthryn/sypi-coding-agent/extension-api";
import {
  assignTask,
  blockingDeps,
  buildBoard,
  createTask,
  listTasks,
  moveTask,
  readTask,
  terminalStatus,
  updateTask,
} from "./store.js";
import { showTask } from "./task-operations.js";
import { createTaskKanbanBoard } from "./kanban.js";
import { createTaskModal } from "./modal.js";
import { TASK_KANBAN_HINT } from "./surface-shared.js";
const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};
const EMPTY_MODAL_LEGEND = () => [""];
function pickerTheme(host) {
  return {
    ...createPickerTheme(host),
    match: (text) => host.fg("accent", host.bold(text)),
  };
}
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
async function pickValue(ctx, items, listTheme, title) {
  return mountBoard(
    ctx,
    (done, host) => {
      return new SearchablePicker({
        items,
        theme: listTheme ?? pickerTheme(host),
        layout: BOARD_LAYOUT,
        maxVisibleRows: BOARD_MAX_VISIBLE,
        onSelect: ({ value }) => {
          done(value);
        },
        onCancel: () => {
          done(undefined);
        },
        onSelectionChange: () => {
          host.requestRender();
        },
      });
    },
    {
      height: "centered",
      size: "medium",
      title,
      // SearchablePicker owns its responsive legend; suppress the board's
      // list default because printable keys filter instead of dismissing.
      legend: EMPTY_MODAL_LEGEND,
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
async function askInput(ctx, title, placeholder, prefill = false) {
  return mountBoard(
    ctx,
    (done, host) => {
      const fields = [
        {
          kind: "text",
          key: "value",
          label: "value",
          initialValue: prefill ? (placeholder ?? "") : "",
          ...(!prefill && placeholder !== undefined ? { placeholder } : {}),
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
      size: "small",
      title,
      // Form owns field focus, validation, and its responsive legend.
      legend: EMPTY_MODAL_LEGEND,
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
        const title = (await askInput(ctx, `New title for ${id}`, doc.meta.title, true))?.trim();
        if (title === undefined || title === "") return;
        updateTask(store, id, { title });
        break;
      }
      case "description": {
        const text =
          typeof ctx.ui.editor === "function"
            ? (await ctx.ui.editor(`Description for ${id} (replaces body)`, doc.body))?.trim()
            : (
                await askInput(
                  ctx,
                  `Description for ${id} (replaces body)`,
                  doc.body.trim() === "" ? "(empty body)" : doc.body.trim(),
                )
              )?.trim();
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
          true,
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
        const name = (
          await askInput(
            ctx,
            `Assign ${id} to (blank = unassign)`,
            doc.meta.assignee ?? "",
            doc.meta.assignee !== null,
          )
        )?.trim();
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
function buildInteractiveTaskBoard(store, done, requestRender, fg, openTicket) {
  return createTaskKanbanBoard(buildBoard(store), done, {
    fullScreen: true,
    requestRender,
    fg,
    openTicket,
    readData: () => buildBoard(store),
  });
}
const TASK_MODAL_LEGEND = legend({
  bindings: [
    {
      kind: "move",
      capability: "cursor",
      keys: [
        ["\x1b[A", -1],
        ["\x1b[B", 1],
      ],
      keyHint: "↑↓",
      pointers: ["wheel"],
      pointerHint: "wheel",
      action: "scroll",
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
function openNestedTaskModal(store, tui, theme, id) {
  const doc = readTask(store, id);
  const docs = listTasks(store);
  const blocking = blockingDeps(doc, docs, terminalStatus(store));
  return new Promise((resolve) => {
    let hideOverlay;
    let hideRequested = false;
    let settled = false;
    const finish = (action) => {
      if (settled) return;
      settled = true;
      hideRequested = true;
      hideOverlay?.();
      resolve(action);
    };
    const fg = (color, text) => theme.fg(color, text);
    const inner = createTaskModal(doc, blocking, finish, fg, {
      requestRender: () => tui.requestRender(),
      showIdentity: false,
    });
    const overlay = modalComponent(inner, {
      title: `tasks · ${doc.meta.id}`,
      theme,
      size: "large",
      legend: TASK_MODAL_LEGEND,
    });
    const handle = tui.showOverlay(overlay, {
      ...modalOverlayOptions("large", {
        columns: process.stdout.columns,
        rows: process.stdout.rows,
      }),
      pointerPolicy: "full",
    });
    hideOverlay = () => handle.hide();
    if (hideRequested) handle.hide();
  });
}
async function openTaskModal(store, ctx, id) {
  const doc = readTask(store, id);
  const docs = listTasks(store);
  const blocking = blockingDeps(doc, docs, terminalStatus(store));
  const detail = () => showTask(store, id);
  let mounted = false;
  let fallbackNotified = false;
  const result = await mountBoard(
    ctx,
    (done, host) => {
      mounted = true;
      return createTaskModal(doc, blocking, done, (color, text) => host.fg(color, text), {
        requestRender: host.requestRender,
      });
    },
    {
      height: "centered",
      size: "large",
      title: `tasks · ${doc.meta.id}`,
      legend: TASK_MODAL_LEGEND,
      cancelValue: () => undefined,
      dialog: async () => {
        fallbackNotified = true;
        ctx.ui.notify(detail(), "info");
        return undefined;
      },
      headless: () => {
        fallbackNotified = true;
        ctx.ui.notify(detail(), "info");
        return undefined;
      },
    },
  );
  // Hosts that report an overlay route without invoking its factory still need
  // the detail fallback; a real modal owns the presentation until it closes.
  if (!mounted && !fallbackNotified) ctx.ui.notify(detail(), "info");
  return result;
}
async function applyTaskModalAction(store, ctx, id, modalAction) {
  if (modalAction?.kind === "edit") {
    await editTask(store, ctx, id);
  } else if (modalAction?.kind === "move") {
    const status = await pickValue(ctx, statusItems(store), undefined, "status");
    if (status !== undefined) {
      try {
        moveTask(store, id, status);
        ctx.ui.notify(`tasks: ${id} → ${status}`, "info");
      } catch (error) {
        ctx.ui.notify(error.message, "warning");
      }
    }
  } else if (modalAction?.kind === "assign") {
    const name = (await askInput(ctx, `Assign ${id} to (blank = unassign)`))?.trim();
    if (name !== undefined) {
      try {
        const doc = assignTask(store, id, name === "" ? null : name);
        ctx.ui.notify(
          name === "" ? `tasks: ${doc.meta.id} unassigned` : `tasks: ${doc.meta.id} → @${name}`,
          "info",
        );
      } catch (error) {
        ctx.ui.notify(error.message, "warning");
      }
    }
  }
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
                  (id, mode = "view") => {
                    const modalPromise =
                      mode === "edit"
                        ? Promise.resolve({ kind: "edit" })
                        : openNestedTaskModal(store, tui, theme, id);
                    void modalPromise
                      .then((modalAction) => applyTaskModalAction(store, ctx, id, modalAction))
                      .then(() => tui.requestRender())
                      .catch((error) => {
                        ctx.ui.notify(
                          error instanceof Error ? error.message : String(error),
                          "warning",
                        );
                      });
                  },
                ),
              frame: {
                title: "tasks",
                size: "full",
                legend: () => [TASK_KANBAN_HINT],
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
                (id, mode = "view") => {
                  const modalPromise =
                    mode === "edit"
                      ? Promise.resolve({ kind: "edit" })
                      : openNestedTaskModal(store, tui, theme, id);
                  void modalPromise
                    .then((modalAction) => applyTaskModalAction(store, ctx, id, modalAction))
                    .then(() => tui.requestRender())
                    .catch((error) => {
                      ctx.ui.notify(
                        error instanceof Error ? error.message : String(error),
                        "warning",
                      );
                    });
                },
              ),
            {
              overlay: true,
              overlayOptions: () =>
                modalOverlayOptions("full", {
                  columns: process.stdout.columns,
                  rows: process.stdout.rows,
                }),
            },
          );
    if (action === undefined) return;
    if (action.kind === "show") {
      try {
        const modalAction = await openTaskModal(store, ctx, action.id);
        await applyTaskModalAction(store, ctx, action.id, modalAction);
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
