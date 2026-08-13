import {
  Form,
  SearchablePicker,
  legend,
  mountBoard,
  modalComponent,
  modalOverlayOptions,
  type BoardHost,
  type ExtensionCommandContext,
  type FormTheme,
  type PickerItem,
  type SearchablePickerTheme,
  type Theme,
  type ThemeColor,
} from "@synthryn/sypi-coding-agent/extension-api";
import { type Component, type TUI, type SelectListLayoutOptions } from "@synthryn/sypi-tui";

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
  type TaskStore,
} from "./store.ts";
import { showTask } from "./task-operations.ts";
import { createTaskKanbanBoard } from "./kanban.ts";
import { createTaskModal } from "./modal.ts";
import { TASK_KANBAN_HINT, type BoardAction, type TaskModalAction } from "./surface-shared.ts";
type Fg = (color: ThemeColor, text: string) => string;

const BOARD_MAX_VISIBLE = 12;
const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};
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

const PRIORITY_ITEMS: PickerItem<string>[] = [
  { value: "high", label: "!! high" },
  { value: "medium", label: "! medium" },
  { value: "low", label: "low" },
  { value: "none", label: "none" },
];

const EDIT_FIELDS: PickerItem<string>[] = [
  { value: "title", label: "title" },
  { value: "description", label: "description" },
  { value: "priority", label: "priority" },
  { value: "tags", label: "tags" },
  { value: "status", label: "status" },
  { value: "assignee", label: "assignee" },
];

function statusItems(store: TaskStore): PickerItem<string>[] {
  return store.config.statuses.map((status) => ({ value: status, label: status }));
}

async function pickValue(
  ctx: ExtensionCommandContext,
  items: readonly PickerItem<string>[],
  listTheme: SearchablePickerTheme | undefined,
  title: string,
): Promise<string | undefined> {
  return mountBoard(
    ctx,
    (done, host) => {
      return new SearchablePicker({
        items,
        theme: listTheme ?? pickerTheme(host),
        layout: BOARD_LAYOUT,
        maxVisibleRows: BOARD_MAX_VISIBLE,
        onSelect: ({ value }): void => {
          done(value);
        },
        onCancel: (): void => {
          done(undefined);
        },
        onSelectionChange: (): void => {
          host.requestRender();
        },
      });
    },
    {
      height: "centered",
      title,
      // SearchablePicker owns its responsive legend; suppress the board's
      // list default because printable keys filter instead of dismissing.
      legend: EMPTY_MODAL_LEGEND,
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

/**
 * One centered free-text entry — the drill-in replacement for the anchored
 * `ctx.ui.input` (off-center from the centered board it drills in from).
 * Same contract: resolves the typed value, or undefined on Esc.
 */
async function askInput(
  ctx: ExtensionCommandContext,
  title: string,
  placeholder?: string,
  prefill = false,
): Promise<string | undefined> {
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
      // Form owns field focus, validation, and its responsive legend.
      legend: EMPTY_MODAL_LEGEND,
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
    ctx.ui.notify((error as Error).message, "warning");
  }
}

function buildInteractiveTaskBoard(
  store: TaskStore,
  done: (action: BoardAction | undefined) => void,
  requestRender: () => void,
  fg: Fg,
  openTicket: (id: string) => void,
): Component {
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

function openNestedTaskModal(
  store: TaskStore,
  tui: TUI,
  theme: Theme,
  id: string,
): Promise<TaskModalAction | undefined> {
  const doc = readTask(store, id);
  const docs = listTasks(store);
  const blocking = blockingDeps(doc, docs, terminalStatus(store));
  return new Promise<TaskModalAction | undefined>((resolve) => {
    let hideOverlay: (() => void) | undefined;
    let hideRequested = false;
    let settled = false;
    const finish = (action: TaskModalAction | undefined): void => {
      if (settled) return;
      settled = true;
      hideRequested = true;
      hideOverlay?.();
      resolve(action);
    };
    const fg: Fg = (color, text): string => theme.fg(color, text);
    const inner = createTaskModal(doc, blocking, finish, fg, {
      requestRender: (): void => tui.requestRender(),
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
    hideOverlay = (): void => handle.hide();
    if (hideRequested) handle.hide();
  });
}

async function openTaskModal(
  store: TaskStore,
  ctx: ExtensionCommandContext,
  id: string,
): Promise<TaskModalAction | undefined> {
  const doc = readTask(store, id);
  const docs = listTasks(store);
  const blocking = blockingDeps(doc, docs, terminalStatus(store));
  const detail = (): string => showTask(store, id);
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
      title: `tasks · ${doc.meta.id}`,
      legend: TASK_MODAL_LEGEND,
      cancelValue: (): undefined => undefined,
      dialog: async (): Promise<TaskModalAction | undefined> => {
        fallbackNotified = true;
        ctx.ui.notify(detail(), "info");
        return undefined;
      },
      headless: (): TaskModalAction | undefined => {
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

async function applyTaskModalAction(
  store: TaskStore,
  ctx: ExtensionCommandContext,
  id: string,
  modalAction: TaskModalAction | undefined,
): Promise<void> {
  if (modalAction?.kind === "edit") {
    await editTask(store, ctx, id);
  } else if (modalAction?.kind === "move") {
    const status = await pickValue(ctx, statusItems(store), undefined, "status");
    if (status !== undefined) {
      try {
        moveTask(store, id, status);
        ctx.ui.notify(`tasks: ${id} → ${status}`, "info");
      } catch (error) {
        ctx.ui.notify((error as Error).message, "warning");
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
        ctx.ui.notify((error as Error).message, "warning");
      }
    }
  }
}

/**
 * Bare `/tasks` (interactive): open the board, loop until Esc. Enter shows a
 * task's full detail; `c`/`e`/`m`/`a` create/edit/move/assign then refresh the
 * rows in place.
 */
export async function runBoard(store: TaskStore, ctx: ExtensionCommandContext): Promise<void> {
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
                  (id, mode = "view") => {
                    const modalPromise =
                      mode === "edit"
                        ? Promise.resolve<TaskModalAction>({ kind: "edit" })
                        : openNestedTaskModal(store, tui, theme, id);
                    void modalPromise
                      .then((modalAction) => applyTaskModalAction(store, ctx, id, modalAction))
                      .then(() => tui.requestRender())
                      .catch((error: unknown) => {
                        ctx.ui.notify(
                          error instanceof Error ? error.message : String(error),
                          "warning",
                        );
                      });
                  },
                ),
              frame: {
                title: "tasks",
                size: "fullscreen",
                legend: () => [TASK_KANBAN_HINT],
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
                (id, mode = "view") => {
                  const modalPromise =
                    mode === "edit"
                      ? Promise.resolve<TaskModalAction>({ kind: "edit" })
                      : openNestedTaskModal(store, tui, theme, id);
                  void modalPromise
                    .then((modalAction) => applyTaskModalAction(store, ctx, id, modalAction))
                    .then(() => tui.requestRender())
                    .catch((error: unknown) => {
                      ctx.ui.notify(
                        error instanceof Error ? error.message : String(error),
                        "warning",
                      );
                    });
                },
              ),
            {
              overlay: true,
              overlayOptions: (): ReturnType<typeof modalOverlayOptions> =>
                modalOverlayOptions("fullscreen", {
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
