import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { COLLAPSED, countTodos, selectPhases, TodoList } from "./view.tsx";

/**
 * The agent's plan: phases of items, collapsible, hidden while empty. It is drawn above the
 * composer (`todos` slot) and, while there is a plan, offered to the right sidebar, which the
 * shell shows when the terminal is wide enough.
 */
export const todos: Feature = {
  id: "todos",
  install({ slots, client, config, actions }) {
    slots.declare("todos", () => <TodoList client={client} placement="bottom" />);
    let offered: Registration | undefined;
    const sync = (): void => {
      const { todos: setting, layout } = config.get();
      const want =
        setting.enabled && layout.todosInSidebar && countTodos(selectPhases(client.get())) > 0;
      if (want && offered?.active !== true) {
        const result = slots.register({
          slot: "sidebar.right",
          owner: "todos",
          op: { kind: "add" },
          render: () => <TodoList client={client} placement="sidebar" />,
        });
        offered = result.ok ? result.registration : undefined;
      } else if (!want) {
        offered?.dispose();
        offered = undefined;
      }
    };
    sync();
    const stops = [client.subscribe(sync), config.subscribe(sync)];
    const undo = actions.register({
      id: "todos.toggle",
      title: "Collapse or expand the todo list",
      run() {
        const sessionId = client.get().activeSessionId;
        if (sessionId === undefined) return { ok: false, reason: "No active session." };
        const open = COLLAPSED in (client.get().ui[sessionId]?.drawers ?? {});
        client.setDrawer(sessionId, COLLAPSED, !open);
        return undefined;
      },
    });
    return () => {
      for (const stop of stops) stop();
      offered?.dispose();
      undo();
    };
  },
};
