import type { Feature } from "../feature.ts";
import { COLLAPSED, TodoList } from "./view.tsx";

/** The agent's plan: phases of items, collapsible, hidden while empty. */
export const todos: Feature = {
  id: "todos",
  install({ slots, client, actions }) {
    slots.declare("todos", () => <TodoList client={client} />);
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
    return undo;
  },
};
