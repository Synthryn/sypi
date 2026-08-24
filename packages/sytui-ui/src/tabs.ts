import { View as NativeView, type UIElement } from "@sytui/jsx";
import { matchingSelectionSnapshot } from "./controllers.ts";
import {
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  withRole,
  withTabState,
} from "./component-helpers.ts";
import {
  actionBindings,
  activeTabIndex,
  cleanProps,
  collectionActionId,
  collectionItemKeys,
  scopedView,
} from "./component-utils.ts";
import { Text } from "./controls.ts";
import { selectionMarker } from "./selection.ts";
import type { CatalogueComponent, TabItem, TabsProps } from "./component-types.ts";

/** A browser-style tab strip with an active, focusable panel. */
export const Tabs: CatalogueComponent<TabsProps> = (props: TabsProps): UIElement => {
  const {
    children,
    items,
    activeId,
    emptyLabel = "no tabs",
    label = "tabs",
    controller,
    bindings,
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
  const enabledCount = items.reduce((count, item) => count + (item.disabled === true ? 0 : 1), 0);
  const surfaceDisabled = enabledCount === 0 || rest.style?.interaction?.disabled === true;
  const routedBindings = surfaceDisabled ? disableBindings(bindings) : bindings;
  const itemKeys = collectionItemKeys(items.map((item) => item.id));
  const tabChildren = items.map((item, index) => {
    const itemKey = itemKeys[index];
    const disabled = surfaceDisabled || item.disabled === true;
    const selected = !disabled && activeIndex === index;
    const tabLabel = Text({ text: item.displayLabel ?? item.label });
    return scopedView(
      cleanProps({
        bindings: [
          ...(selected && routedBindings !== undefined ? routedBindings : []),
          ...actionBindings(
            item.commandId ?? "tabs.select",
            `select ${item.label}`,
            disabled,
            ["Enter", " ", "ArrowLeft", "ArrowRight"],
            collectionActionId(rest.id, "tab", itemKey, index),
          ),
        ],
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
      rest.id,
      "tab",
      itemKey,
      index,
    );
  });
  const tabList = NativeView(
    cleanProps({
      label: `${label} list`,
      children: tabChildren,
      style: mergeInteraction(
        mergeLayout(undefined, { direction: "row", gap: 1, overflow: "scroll" }),
        { disabled: surfaceDisabled, focusable: false },
      ),
      semantics: withRole(
        {
          value: active?.label ?? emptyLabel,
          ...(surfaceDisabled ? { state: { disabled: true } } : {}),
        },
        "tablist",
        `${label} list`,
      ),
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
      style: mergeInteraction(mergeLayout(rest.style, { direction: "column", overflow: "clip" }), {
        disabled: surfaceDisabled,
        focusable: false,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(surfaceDisabled ? { state: { ...rest.semantics?.state, disabled: true } } : {}),
        },
        "region",
        label,
      ),
    }),
  );
};

export type { TabItem, TabsProps };
