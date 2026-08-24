import type { UIActionBinding, UIStyle } from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";

export function dialogBindings(): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId: "dialog.close",
      title: "close dialog",
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

export function defaultDrawerBindings(
  commandId: string,
  label: string,
): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `close ${label}`,
      keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
      pointerRoutes: Object.freeze([{ gesture: "context" as const, button: "secondary" as const }]),
    }),
  ]);
}

export function drawerStyle(style: UIStyle | undefined): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: "row",
      width: { kind: "percent", basisPoints: 10_000 },
      height: { kind: "percent", basisPoints: 10_000 },
    },
  };
}

export function shellStyle(style: UIStyle | undefined, direction: "column" | "row"): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction,
      width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
    },
  };
}

export function drawerCells(
  value: number,
): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({
    kind: "cells",
    value: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0,
  });
}
