import type { UIActionBinding, UIKey, UILayoutStyle, UIPointerRoute } from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import { fraction } from "./component-helpers.ts";

export function activeTabIndex(
  items: readonly {
    readonly id: UIKey;
    readonly disabled?: boolean;
    readonly selected?: boolean;
  }[],
  activeId: UIKey | undefined,
  controllerIndex?: number,
): number {
  if (items.length === 0) return -1;
  if (
    controllerIndex !== undefined &&
    controllerIndex >= 0 &&
    controllerIndex < items.length &&
    items[controllerIndex]?.disabled !== true
  ) {
    return controllerIndex;
  }
  if (activeId !== undefined) {
    const requested = items.findIndex((item) => sameKey(item.id, activeId));
    if (requested >= 0 && items[requested]?.disabled !== true) return requested;
  }
  const selected = items.findIndex((item) => item.selected === true && item.disabled !== true);
  if (selected >= 0) return selected;
  return items.findIndex((item) => item.disabled !== true);
}

export function sameKey(left: UIKey, right: UIKey): boolean {
  return String(left) === String(right);
}

export function cellLayout(columnCount: number): UILayoutStyle {
  return {
    width: fraction(columnCount > 0 ? 1 : 1),
    overflow: "clip",
  };
}

export function tableCell(value: string | number | bigint | undefined): string {
  return value === undefined ? "" : String(value);
}

export function actionBindings(
  commandId: string,
  title: string,
  disabled: boolean,
  keys: readonly string[],
  actionId?: UIKey,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId,
      title,
      disabled,
      keyboardRoutes: Object.freeze(
        keys.map((key) => Object.freeze({ keys: Object.freeze([key]) })),
      ),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
  ]);
}

/** Append missing pointer routes without rebuilding authored action IDs. */
export function appendPointerRoutes(
  bindings: readonly UIActionBinding[] | undefined,
  routes: readonly UIPointerRoute[],
): readonly UIActionBinding[] | undefined {
  if (bindings === undefined || routes.length === 0) return bindings;
  return Object.freeze(
    bindings.map((binding) => {
      const pointerRoutes = [...(binding.pointerRoutes ?? [])];
      const seen = new Set<string>(pointerRoutes.map(pointerRouteKey));
      for (const route of routes) {
        const key = pointerRouteKey(route);
        if (seen.has(key)) continue;
        seen.add(key);
        pointerRoutes.push(Object.freeze({ ...route }));
      }
      return Object.freeze({ ...binding, pointerRoutes: Object.freeze(pointerRoutes) });
    }),
  );
}

export function selectionNavigationBindings(
  label: string,
  disabled: boolean,
  actionId?: UIKey,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.previous",
      title: `previous ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["k"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.next",
      title: `next ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
        Object.freeze({ keys: Object.freeze(["j"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.first",
      title: `first ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Home"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.last",
      title: `last ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["End"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      ...(actionId === undefined ? {} : { actionId }),
      commandId: "selection.scroll",
      title: `scroll ${label}`,
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([Object.freeze({ gesture: "scroll" as const, button: null })]),
    }),
  ]);
}

export function editorBindings(
  saveCommandId: string,
  cancelCommandId: string,
  disabled: boolean,
  focusKey = "Enter",
): readonly UIActionBinding[] {
  const focusBinding = appendPointerRoutes(
    actionBindings("editor.focus", "focus editor", disabled, [focusKey]),
    [{ gesture: "drag", button: "primary" }],
  );
  return Object.freeze([
    ...(focusBinding ?? []),
    ...actionBindings(saveCommandId, "save editor", disabled, ["Control+S"]),
    ...actionBindings(cancelCommandId, "cancel editor", disabled, ["Escape"]),
  ]);
}

function pointerRouteKey(route: UIPointerRoute): string {
  const button =
    route.button === undefined ? "default" : route.button === null ? "any" : route.button;
  return `${route.gesture}:${button}`;
}

export function dismissBindings(commandId: string, title: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
}

export function cleanProps(
  props: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
