import { getSelectListTheme, mountBoard } from "@synthryn/sypi-coding-agent/extension-api";
import { BOARD_HINT, buildMemoryBoardItems, createMemoryBoard } from "./board.js";
import { sessionIdOf } from "./capture.js";
import { EmbedderUnavailableError } from "./embed.js";
function formatMemoryLine(note) {
  return `${note.id}  ${note.text}`;
}
export function registerMemoryCommand(api, getDeps, ops, listLimit, searchK) {
  // Human-facing /memory shares the one `getDeps` closure with the tool above,
  // so command and tool never diverge. Bare and `<query>` forms open a
  // centered board, including when the store has no matching rows. `forget
  // <id>` stays a direct fast path. Non-TUI/no-UI falls back to a plain-text
  // notify dump for all three forms.
  api.registerCommand("memory", {
    description: "Browse, search, add, or forget memories: /memory [<query> | forget <id>]",
    handler: async (args, ctx) => {
      const trimmed = args.trim();
      const deps = await getDeps(ctx);
      // Degradation is announced where a user is already looking at memory,
      // rather than left to be inferred from notes quietly not coming back.
      if (deps.notice !== undefined) ctx.ui.notify(deps.notice, "warning");
      // Text-only fallback returns after the warning when search cannot run;
      // TUI mode still opens the board so `/memory` remains a modal entry point.
      const searchOrNothing = async (query) => {
        try {
          return await ops.search(deps, ctx.cwd, query, searchK);
        } catch (error) {
          if (error instanceof EmbedderUnavailableError) return undefined;
          throw error;
        }
      };
      const [keyword, ...rest] = trimmed.split(/\s+/);
      if (keyword?.toLowerCase() === "forget") {
        const id = rest.join(" ").trim();
        if (id === "") {
          ctx.ui.notify("usage: /memory forget <id>", "error");
          return;
        }
        const removed = ops.forget(deps, id);
        ctx.ui.notify(removed ? `forgot ${id}` : `no note with id ${id}`, "info");
        return;
      }
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        if (trimmed === "") {
          const notes = ops.list(deps, ctx.cwd, listLimit);
          ctx.ui.notify(
            notes.length === 0 ? "no memories" : notes.map(formatMemoryLine).join("\n"),
            "info",
          );
          return;
        }
        const hits = await searchOrNothing(trimmed);
        if (hits === undefined) return;
        ctx.ui.notify(
          hits.length === 0 ? "no matching notes" : hits.map(formatMemoryLine).join("\n"),
          "info",
        );
        return;
      }
      const rows =
        trimmed === "" ? ops.list(deps, ctx.cwd, listLimit) : await searchOrNothing(trimmed);
      const emptyMessage =
        rows === undefined
          ? "memory search unavailable"
          : rows.length === 0
            ? trimmed === ""
              ? "no memories"
              : "no matching notes"
            : undefined;
      const action = await mountBoard(
        ctx,
        (done) =>
          createMemoryBoard(
            buildMemoryBoardItems(rows ?? []),
            getSelectListTheme(),
            done,
            true,
            emptyMessage,
          ),
        {
          height: "centered",
          title: trimmed === "" ? "memory" : `memory: ${trimmed}`,
          legend: () => [BOARD_HINT],
        },
      );
      if (action === undefined) return;
      if (action.kind === "add") {
        const entered = await ctx.ui.input("add memory", "enter a note to save");
        if (entered === undefined) return;
        const text = entered.trim();
        if (text === "") {
          ctx.ui.notify("memory: enter text", "error");
          return;
        }
        try {
          const sessionId = sessionIdOf(ctx);
          const source = {
            trigger: "manual",
            ...(sessionId === undefined ? {} : { sessionId }),
          };
          const saved = await ops.add(deps, ctx.cwd, text, undefined, source);
          ctx.ui.notify(`memory: saved to ${saved.namespace}`, "info");
        } catch (error) {
          if (error instanceof EmbedderUnavailableError) {
            ctx.ui.notify(error.message, "warning");
            return;
          }
          throw error;
        }
        return;
      }
      if (action.kind === "view") {
        const row = rows?.find((note) => note.id === action.id);
        ctx.ui.notify(row?.text ?? `no note with id ${action.id}`, "info");
        return;
      }
      const removed = ops.forget(deps, action.id);
      ctx.ui.notify(removed ? `forgot ${action.id}` : `no note with id ${action.id}`, "info");
    },
  });
}
