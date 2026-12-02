import type { RuntimeControl } from "../../../runtime/control.ts";
import type { Feature } from "../../feature.ts";
import { bindPage } from "../../page.ts";
import { doneClock } from "../done-clock.ts";
import { BOARD_OPEN, createBoardPage, createTimeline } from "./model.ts";
import { BoardView } from "./view.tsx";

/**
 * `/board`: the agent's todo list as kanban columns. The board only reads the plan; a note on a
 * card, or a request to skip it, goes to the agent as a prompt (queued behind a running turn), so
 * the agent's own list is never edited from here. Built per client: it reads the runtime control.
 */
export function todoBoardFeature(deps: {
  readonly control: RuntimeControl;
  readonly now?: () => number;
}): Feature {
  return {
    id: "todo-board",
    install({ slots, client, actions, config }) {
      const now = deps.now ?? Date.now;
      const timeline = createTimeline(client, now);
      doneClock(client, now);
      const page = createBoardPage();
      const unbind = bindPage(
        slots,
        "todo-board",
        page,
        () => (
          <BoardView
            page={page}
            client={client}
            timeline={timeline}
            control={deps.control}
            now={now}
          />
        ),
        () => page.set((s) => ({ ...s, open: false })),
      );
      let undo: (() => void) | undefined;
      const sync = (): void => {
        const enabled = config.get().todoBoard.enabled;
        if (enabled && undo === undefined) {
          undo = actions.provide({
            id: BOARD_OPEN,
            title: "Todo board",
            slash: ["board"],
            run: () =>
              page.set((s) => ({
                ...s,
                open: true,
                note: undefined,
                message: undefined,
                error: undefined,
              })),
          });
        } else if (!enabled && undo !== undefined) {
          undo();
          undo = undefined;
          page.set((s) => ({ ...s, open: false }));
        }
      };
      sync();
      const stop = config.subscribe(sync);
      return () => {
        stop();
        undo?.();
        unbind();
        timeline.dispose();
      };
    },
  };
}
