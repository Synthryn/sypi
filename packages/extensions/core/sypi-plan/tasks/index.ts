/**
 * Native markdown task store. One `tasks` tool (op: list|show|create|move|
 * assign|commit) plus one command: bare `/tasks` opens the editable board,
 * `/tasks board` opens the same Kanban in TUI mode. The store interops with an
 * existing in-repo `.ordna`/`tasks` source when present, else keeps per-repo
 * state under `~/.sypi`. Ids are prefix-agnostic (T-/MEM-/J-…); `depends_on`
 * edges hide blocked tasks until their dependencies clear.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";

import { PLAIN_STYLE, renderKanban } from "./board.ts";
import { parseTaskArgs, taskCommandParams, taskParameters, TASKS_USAGE } from "./command.ts";
import type { TaskDoc } from "./frontmatter.ts";
import { createTaskBoard } from "./board-surface.ts";
import { createTaskKanbanBoard } from "./kanban.ts";
import { createTaskModal } from "./modal.ts";
import { runBoard } from "./interactive.ts";
import { buildBoard, openStore, type TaskStore } from "./store.ts";
import { runTaskOperation, taskLine, type TaskOperationHost } from "./task-operations.ts";

export type { TaskParams } from "./command.ts";
export {
  BOARD_HINT,
  TASK_KANBAN_HINT,
  taskBoardViewportRows,
  taskDetail,
  type BoardAction,
  type TaskModalAction,
} from "./surface-shared.ts";
export { createTaskBoard, createTaskKanbanBoard, createTaskModal };

export function buildTaskRows(docs: readonly TaskDoc[]): Array<{ value: string; label: string }> {
  return docs.map((doc) => ({ value: doc.meta.id, label: taskLine(doc) }));
}

function boardText(store: TaskStore): string {
  return renderKanban(buildBoard(store), 80, PLAIN_STYLE, { hint: false }).join("\n");
}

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
        // The shared editable Kanban; plain text when headless.
        try {
          const store = openStore(ctx.cwd);
          if (ctx.mode !== "tui" || !ctx.hasUI) {
            ctx.ui.notify(boardText(store), "info");
            return;
          }
          await runBoard(store, ctx);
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
