import type { CatalogueComponent } from "./component-types.ts";
import {
  ScrollArea as NativeScrollArea,
  type UIActionBinding,
  type UICommonProps,
  type UIElement,
  type UILayoutStyle,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";
import type { VirtualizationController } from "@sytui/controllers";
import { createActionBinding } from "./actions.ts";
import { disableBindings } from "./component-helpers.ts";

/** Scene scroll coordinates use the contract's bounded cell dimension. */
export const MAX_SCROLL_OFFSET = 1_000_000;

export interface ScrollAreaProps extends UICommonProps {
  readonly label?: string;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  /** Optional bounded scroll state; the snapshot is projected into offsets. */
  readonly controller?: VirtualizationController;
  /** Command registered by the application for wheel and arrow scrolling. */
  readonly scrollCommandId?: string;
}

/** A focusable, wheel-aware scroll surface backed by an optional controller. */
export const ScrollArea: CatalogueComponent<ScrollAreaProps> = (
  props: ScrollAreaProps,
): UIElement => {
  const {
    children,
    label = "scroll area",
    offsetColumn = 0,
    offsetRow = 0,
    controller,
    scrollCommandId = "virtualization.scroll",
    bindings,
    ...rest
  } = props;
  const disabled = rest.style?.interaction?.disabled === true;
  const row = controller?.snapshot.offset ?? offsetRow;
  const routedBindings = bindings ?? scrollBindings(scrollCommandId, label);
  return NativeScrollArea(
    cleanProps({
      ...rest,
      children,
      offsetColumn: nonNegativeOffset(offsetColumn),
      offsetRow: nonNegativeOffset(row),
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, { direction: "column", overflow: "scroll" }),
        {
          disabled,
          focusable: !disabled,
        },
      ),
      semantics: withRole(
        {
          ...rest.semantics,
          value: rest.semantics?.value ?? `row ${String(nonNegativeOffset(row))}`,
        },
        "region",
        label,
      ),
      bindings: disabled ? disableBindings(routedBindings) : routedBindings,
    }),
  );
};

function scrollBindings(commandId: string, label: string): readonly UIActionBinding[] {
  return Object.freeze([
    createActionBinding({
      commandId,
      title: `scroll ${label}`,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
      ]),
      pointerRoutes: Object.freeze([Object.freeze({ gesture: "scroll" as const, button: null })]),
    }),
  ]);
}

function nonNegativeOffset(value: number): number {
  return Number.isSafeInteger(value) ? Math.min(MAX_SCROLL_OFFSET, Math.max(0, value)) : 0;
}

function mergeLayout(style: UIStyle | undefined, patch: UILayoutStyle): UIStyle {
  return { ...style, layout: { ...style?.layout, ...patch } };
}

function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  const baseStyle = style ?? {};
  return {
    ...baseStyle,
    interaction: {
      ...baseStyle.interaction,
      ...patch,
      pointerEvents: baseStyle.interaction?.pointerEvents ?? "auto",
    },
  };
}

function withRole(
  semantics: Readonly<Omit<UISemantics, "role">> | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

function cleanProps(props: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
