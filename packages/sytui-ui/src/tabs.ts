import { View as NativeView, type UIElement } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withTabState,
} from "./component-helpers.ts";
import { actionBindings, activeTabIndex, cleanProps } from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionMarker } from "./selection.ts";
import type { TabItem, TabsProps } from "./component-types.ts";

/** A browser-style tab strip with an active, focusable panel. */
export const Tabs = (props: TabsProps): UIElement => {
  const {
    children,
    items,
    activeId,
    emptyLabel = "no tabs",
    label = "tabs",
    controller,
    ...rest
  } = props;
  const selection =
    controller === undefined
      ? undefined
      : matchingSelectionSnapshot(
          controller.snapshot,
          items.map((item) => item.id),
        );
  const activeIndex = activeTabIndex(items, activeId, selection?.activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const tabChildren = items.map((item, index) => {
    const disabled = item.disabled === true;
    const selected = !disabled && activeIndex === index;
    const tabLabel = Text({ text: item.displayLabel ?? item.label });
    return NativeView(
      cleanProps({
        id: item.id,
        bindings: actionBindings(
          item.commandId ?? "tabs.select",
          `select ${item.label}`,
          disabled,
          ["Enter", " ", "ArrowLeft", "ArrowRight"],
          item.id,
        ),
        label: item.label,
        children: selected ? [selectionMarker(), tabLabel] : tabLabel,
        style: mergeInteraction(
          mergeLayout(undefined, { direction: "row", width: fraction(1), overflow: "clip" }),
          { disabled, focusable: selected },
        ),
        semantics: withRole(
          withTabState({ name: item.label }, selected, disabled),
          "tab",
          item.label,
        ),
      }),
    );
  });
  const tabList = NativeView(
    cleanProps({
      label: `${label} list`,
      children: tabChildren,
      style: mergeLayout(undefined, { direction: "row", gap: 1, overflow: "scroll" }),
      semantics: withRole({ value: active?.label ?? emptyLabel }, "tablist", `${label} list`),
    }),
  );
  const panel = NativeView(
    cleanProps({
      ...(rest.id === undefined ? {} : { id: `${String(rest.id)}:panel` }),
      label: active?.label ?? `${label} panel`,
      children: active?.panel ?? children ?? Text({ text: emptyLabel, tone: "muted" }),
      style: mergeLayout(undefined, { overflow: "clip" }),
      semantics: withRole(
        { value: active?.label ?? emptyLabel },
        "tabpanel",
        active?.label ?? `${label} panel`,
      ),
    }),
  );
  return NativeView(
    cleanProps({
      ...rest,
      children: [tabList, panel],
      label,
      style: mergeLayout(rest.style, { direction: "column", overflow: "clip" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

export type { TabItem, TabsProps };
