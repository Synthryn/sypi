/** A named operation. Keyboard, palette and slash entry points all run through the registry. */
export interface Action {
  readonly id: string;
  readonly title: string;
  readonly run: (argument?: string) => void;
}

export interface ActionRegistry {
  register(action: Action): void;
  get(id: string): Action | undefined;
  list(): readonly Action[];
  run(id: string, argument?: string): void;
}

export function createActionRegistry(): ActionRegistry {
  const actions = new Map<string, Action>();
  return {
    register(action) {
      actions.set(action.id, action);
    },
    get: (id) => actions.get(id),
    list: () => [...actions.values()],
    run(id, argument) {
      const action = actions.get(id);
      if (action === undefined) throw new Error(`unknown action: ${id}`);
      action.run(argument);
    },
  };
}
