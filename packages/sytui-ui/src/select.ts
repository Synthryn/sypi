import type { ListController } from "@sytui/controllers";
import {
  Overlay as NativeOverlay,
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withExpanded,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import { Button, Text } from "./controls.ts";
import { List, type ListProps } from "./list.ts";
import { Popover } from "./overlays.ts";
import { FailureState } from "./states.ts";
import { suffixedId } from "./catalogue/shell-policy.ts";
import { matchingSelectionSnapshot } from "./controllers.ts";
import type { CatalogueComponent, ListItem } from "./component-types.ts";

const MAX_SELECT_TEXT_LENGTH = 4_096;
const DEFAULT_LABEL = "select";
const DEFAULT_PLACEHOLDER = "select an option";
const DEFAULT_EMPTY_LABEL = "no options";

/** A single selectable value shared with the list renderer. */
export type SelectItem = ListItem;

/** Alias for callers who use option terminology for a single-choice control. */
export type SelectOption = SelectItem;

export interface SelectProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly SelectItem[];
  readonly selectedId?: UIKey;
  /** Controlled visibility for the option surface. */
  readonly open?: boolean;
  readonly placeholder?: string;
  readonly emptyLabel?: string;
  /** Validation or loading failure text shown below the control. */
  readonly error?: string;
  readonly disabled?: boolean;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: ListController;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  /** Command emitted when an enabled option is activated. */
  readonly selectCommandId?: string;
}

interface SelectModel {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly listItems: ListProps["items"];
  readonly selectedId: UIKey | undefined;
  readonly triggerValue: string;
  readonly triggerDisabled: boolean;
  readonly expanded: boolean;
  readonly openCommandId: string;
  readonly closeCommandId: string;
}

/**
 * A controlled single-choice trigger and option list.
 *
 * Select intentionally does not own open or selected state. The trigger and
 * list emit portable commands, while ListController supplies the active item
 * snapshot when its item identity matches the current props.
 */
export const Select: CatalogueComponent<SelectProps> = (props: SelectProps): UIElement => {
  const {
    children,
    items,
    selectedId,
    open = false,
    label: sourceLabel = DEFAULT_LABEL,
    placeholder: sourcePlaceholder = DEFAULT_PLACEHOLDER,
    emptyLabel: sourceEmptyLabel = DEFAULT_EMPTY_LABEL,
    error: sourceError,
    disabled = false,
    controller,
    openCommandId = "select.open",
    closeCommandId = "select.close",
    selectCommandId = "select.select",
    bindings,
    id,
    semantics,
    style,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, DEFAULT_LABEL);
  const placeholder = boundedText(sourcePlaceholder, DEFAULT_PLACEHOLDER);
  const emptyLabel = boundedText(sourceEmptyLabel, DEFAULT_EMPTY_LABEL);
  const error = normalizeOptionalText(sourceError);
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const selectedIndex = selectedItemIndex(items, selectedId, selection);
  const selected = selectedIndex < 0 ? undefined : items[selectedIndex];
  const selectedLabel = selected?.label;
  const triggerValue = selectedLabel ?? (items.length === 0 ? emptyLabel : placeholder);
  const unavailable = disabled || style?.interaction?.disabled === true;
  const triggerDisabled = unavailable || items.every((item) => item.disabled === true);
  const model: SelectModel = {
    id,
    label,
    listItems: items.map((item) => ({
      ...item,
      commandId: item.commandId ?? selectCommandId,
    })),
    selectedId,
    triggerValue,
    triggerDisabled,
    expanded: open && !unavailable,
    openCommandId,
    closeCommandId,
  };
  const trigger = renderTrigger(model, semantics, error, bindings);
  const overlay = renderOptions(model, controller, emptyLabel);
  const feedback = renderError(model, error);
  const rootChildren: UIChild[] = [trigger, overlay, ...(feedback === undefined ? [] : [feedback])];
  if (children !== undefined) rootChildren.push(children);
  return NativeView(
    cleanProps({
      ...rest,
      id,
      children: rootChildren,
      label,
      style: mergeLayout(style, { direction: "column", overflow: "clip" }),
      semantics: withRole(
        {
          ...semantics,
          value: semantics?.value ?? triggerValue,
          state: { ...semantics?.state, disabled: triggerDisabled, expanded: model.expanded },
        },
        "region",
        label,
      ),
    }),
  );
};

function renderTrigger(
  model: SelectModel,
  semantics: UISemantics | undefined,
  error: string | undefined,
  bindings: SelectProps["bindings"],
): UIElement {
  const triggerDescription =
    error === undefined
      ? semantics?.description
      : semantics?.description === undefined
        ? `error: ${error}`
        : `${semantics.description}; error: ${error}`;
  return Button({
    id: suffixedId(model.id, "trigger"),
    label: model.label,
    disabled: model.triggerDisabled,
    commandId: model.expanded ? model.closeCommandId : model.openCommandId,
    bindings:
      bindings ??
      actionBindings(
        model.expanded ? model.closeCommandId : model.openCommandId,
        model.expanded ? `close ${model.label}` : `open ${model.label}`,
        model.triggerDisabled,
        model.expanded
          ? ["Enter", " ", "ArrowDown", "ArrowUp", "Escape"]
          : ["Enter", " ", "ArrowDown", "ArrowUp"],
      ),
    semantics: withRole(
      withValue(
        withExpanded(
          withDisabled(
            {
              ...semantics,
              ...(triggerDescription === undefined ? {} : { description: triggerDescription }),
            },
            model.triggerDisabled,
          ),
          model.expanded,
        ),
        semantics?.value ?? model.triggerValue,
      ),
      "button",
      model.label,
    ),
    style: { layout: { width: fraction(1), overflow: "clip" } },
    children: Text({ text: model.triggerValue }),
  });
}

function renderOptions(
  model: SelectModel,
  controller: ListController | undefined,
  emptyLabel: string,
): UIElement {
  const options = List({
    id: suffixedId(model.id, "options"),
    label: `${model.label} options`,
    items: model.listItems,
    selectedId: model.selectedId,
    controller,
    emptyLabel,
    navigation: true,
    style: { layout: { overflow: "scroll" } },
  });
  const anchorId = suffixedId(model.id, "trigger");
  const panel = NativeOverlay(
    cleanProps({
      id: suffixedId(model.id, "panel"),
      layer: "popover",
      label: `${model.label} option panel`,
      children: options,
      style: mergeInteraction(mergeLayout(undefined, { direction: "column", overflow: "clip" }), {
        disabled: model.triggerDisabled,
        focusable: false,
      }),
      semantics: withRole(
        anchorId === undefined ? {} : { relationships: [anchorId] },
        "region",
        `${model.label} option panel`,
      ),
    }),
  );
  const backdrop = outsideCloseSurface({
    id: suffixedId(model.id, "close"),
    label: model.label,
    commandId: model.closeCommandId,
    disabled: !model.expanded,
  });
  return Popover({
    id: suffixedId(model.id, "popover"),
    label: `${model.label} options`,
    description: `choose a value for ${model.label}`,
    open: model.expanded,
    dismissible: true,
    closeCommandId: model.closeCommandId,
    anchorId,
    role: "menu",
    layer: "popover",
    style: {
      layout: {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        height: { kind: "percent", basisPoints: 10_000 },
        overflow: "clip",
      },
    },
    children: [panel, backdrop],
  });
}

function renderError(model: SelectModel, error: string | undefined): UIElement | undefined {
  return error === undefined
    ? undefined
    : FailureState({
        id: suffixedId(model.id, "error"),
        label: `${model.label} error`,
        message: error,
      });
}

function outsideCloseSurface(options: {
  readonly id: UIKey | undefined;
  readonly label: string;
  readonly commandId: string;
  readonly disabled: boolean;
}): UIElement {
  const closeLabel = `close ${options.label}`;
  const bindings: readonly UIActionBinding[] = Object.freeze([
    createActionBinding({
      commandId: options.commandId,
      title: closeLabel,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([
        Object.freeze({ gesture: "activate" as const, button: "primary" as const }),
        Object.freeze({ gesture: "context" as const, button: "secondary" as const }),
      ]),
    }),
  ]);
  const style = mergeInteraction(
    mergeLayout(undefined, {
      direction: "column",
      width: fraction(1),
      height: { kind: "percent", basisPoints: 10_000 },
    }),
    { disabled: options.disabled, focusable: false },
  );
  return NativeView(
    cleanProps({
      id: options.id,
      label: closeLabel,
      children: Text({ text: "" }),
      style: {
        ...style,
        interaction: { ...style.interaction, pointerEvents: "auto" },
      },
      semantics: withRole({ state: { disabled: options.disabled } }, "region", closeLabel),
      bindings,
    }),
  );
}

function selectedItemIndex(
  items: readonly SelectItem[],
  selectedId: UIKey | undefined,
  selection: ReturnType<typeof matchingSelectionSnapshot>,
): number {
  if (selection !== undefined) return selection.selectedIndices[0] ?? -1;
  if (selectedId !== undefined) {
    const index = items.findIndex((item) => String(item.id) === String(selectedId));
    return index >= 0 && items[index]?.disabled !== true ? index : -1;
  }
  return items.findIndex((item) => item.selected === true && item.disabled !== true);
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, "").trim();
  return normalized.length === 0 ? undefined : normalized;
}

function boundedText(value: string, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  if (normalized.length <= MAX_SELECT_TEXT_LENGTH) return normalized;
  return Array.from(normalized).slice(0, MAX_SELECT_TEXT_LENGTH).join("");
}
