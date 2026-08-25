import { PLAIN_STYLE, renderKanban } from "./board.js";
import { parseTaskArgs, taskCommandParams, taskParameters, TASKS_USAGE } from "./command.js";
import { createTaskBoard } from "./board-surface.js";
import { createTaskKanbanBoard } from "./kanban.js";
import { createTaskModal } from "./modal.js";
import { runBoard } from "./interactive.js";
import { buildBoard, openStore } from "./store.js";
import { runTaskOperation, taskLine } from "./task-operations.js";
export {
  BOARD_HINT,
  TASK_KANBAN_HINT,
  taskBoardViewportRows,
  taskDetail,
} from "./surface-shared.js";
export { createTaskBoard, createTaskKanbanBoard, createTaskModal };
export function buildTaskRows(docs) {
  return docs.map((doc) => ({ value: doc.meta.id, label: taskLine(doc) }));
}
function boardText(store) {
  return renderKanban(buildBoard(store), 80, PLAIN_STYLE, { hint: false }).join("\n");
}
function taskHost(api, ctx) {
  return {
    exec: (command, args, options) => api.exec(command, args, options),
    confirm: async (title, message) => (ctx.hasUI ? ctx.ui.confirm(title, message) : false),
  };
}
export default function (api) {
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
          content: [{ type: "text", text: error.message }],
          details: undefined,
          isError: true,
        };
      }
    },
  });
  api.registerCommand("tasks", {
    description:
      "shared task board for /plan groups: /tasks board|list|show|create|move|assign|commit",
    handler: async (args, ctx) => {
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
          ctx.ui.notify(error.message, "warning");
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
          ctx.ui.notify(error.message, "warning");
        }
        return;
      }
      try {
        const params = taskCommandParams(sub, parseTaskArgs(rest));
        const store = openStore(ctx.cwd);
        ctx.ui.notify(await runTaskOperation(store, params, taskHost(api, ctx)), "info");
      } catch (error) {
        ctx.ui.notify(error.message, "warning");
      }
    },
  });
}
