import { createActionBinding, type ListController } from "sytui/ui";
import type { UIActionBinding, UIActionContext } from "@sytui/jsx";

const MOVEMENTS = [
  ["previous", ["ArrowUp", "k"]],
  ["next", ["ArrowDown", "j"]],
  ["first", ["Home"]],
  ["last", ["End"]],
] as const;

/**
 * Keyboard and wheel navigation for one rendered list, under command ids of its own. The
 * framework's shared `selection.*` ids would collide between lists, so each list instance owns
 * `${prefix}.previous|next|first|last|scroll` and the view mounts them with its list.
 */
export function listNavigation(prefix: string, label: string) {
  const scroll = `${prefix}.scroll`;
  const commands = [...MOVEMENTS.map(([movement]) => `${prefix}.${movement}`), scroll];
  return {
    commands,
    scrollCommandId: scroll,
    bindings: MOVEMENTS.map(([movement, keys]) =>
      createActionBinding({
        commandId: `${prefix}.${movement}`,
        title: `${movement} ${label}`,
        keyboardRoutes: keys.map((key) => ({ keys: [key] })),
        pointerRoutes: [],
      }),
    ) satisfies readonly UIActionBinding[],
    scrollBinding: createActionBinding({
      commandId: scroll,
      title: `scroll ${label}`,
      keyboardRoutes: [],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    }),
    /** Handlers moving `selection`; `allowed` gates every movement. */
    handlers(
      selection: ListController,
      allowed: (action: UIActionContext) => boolean,
      moved: () => void,
    ): Record<string, (action: UIActionContext) => void> {
      const handlers: Record<string, (action: UIActionContext) => void> = {};
      for (const [movement] of MOVEMENTS) {
        handlers[`${prefix}.${movement}`] = (action) => {
          if (action.inputRoute !== "keyboard" || !allowed(action)) return;
          selection.dispatch({ kind: "command", commandId: `selection.${movement}` });
          moved();
        };
      }
      handlers[scroll] = (action) => {
        if (action.inputRoute !== "pointer" || action.gesture !== "scroll" || !allowed(action))
          return;
        const delta = action.pointer?.deltaRow ?? action.pointer?.dy ?? 0;
        selection.dispatch({
          kind: "command",
          commandId: delta > 0 ? "selection.next" : "selection.previous",
        });
        moved();
      };
      return handlers;
    },
  };
}
