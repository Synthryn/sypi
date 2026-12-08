import type { Registration } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { TodoUpdateCard } from "./card.tsx";
import { doneClock } from "./done-clock.ts";
import { COLLAPSED, currentPhase, flipDrawer, phaseKey } from "./model.ts";
import { countTodos, selectPhases, TodoList } from "./view.tsx";

/**
 * The agent's plan: phases of items, collapsible, hidden while empty. It is drawn above the
 * composer (`todos` slot) and, while there is a plan, offered to the right sidebar, which the
 * shell shows when the terminal is wide enough.
 */
export const todos: Feature = {
  id: "todos",
  install({ slots, client, config, actions }) {
    doneClock(client);
    slots.declare("todos", () => <TodoList client={client} placement="bottom" />);
    slots.declare("todos", () => <TodoList client={client} placement="minimal" />, "minimal");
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
    const undo = [
      actions.provide({
        id: "todos.toggle",
        title: "Collapse or expand the todo list",
        run: () =>
          flipDrawer(client, COLLAPSED) ? undefined : { ok: false, reason: "No active session." },
      }),
      actions.provide({
        id: "todos.togglePhase",
        title: "Collapse or expand the current todo phase",
        run(name) {
          const phases = selectPhases(client.get());
          const phase =
            name === undefined ? currentPhase(phases) : phases.find((p) => p.name === name);
          if (phase === undefined) return { ok: false, reason: "No todo phase to toggle." };
          flipDrawer(client, phaseKey(phase.name));
          return undefined;
        },
      }),
    ];
    slots.declare("tool.card.todo", ({ toolCallId }) => (
      <TodoUpdateCard client={client} toolCallId={toolCallId} />
    ));
    return () => {
      for (const stop of stops) stop();
      offered?.dispose();
      for (const step of undo.toReversed()) step();
    };
  },
};
