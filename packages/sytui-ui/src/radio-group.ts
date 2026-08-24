import {
  View as NativeView,
  type UIActionBinding,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { actionBindings, activeTabIndex, cleanProps, scopedNodeId } from "./component-utils.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { Radio, Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { withResponsiveColumns } from "./responsive.ts";

const MAX_RADIO_GROUP_LABEL_LENGTH = 4_096;
const MAX_RADIO_GROUP_DESCRIPTION_LENGTH = 16_384;

/** A stable option identity and label for a single-choice group. */
export interface RadioGroupItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface RadioGroupProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly RadioGroupItem[];
  readonly selectedId?: UIKey;
  readonly orientation?: "horizontal" | "vertical";
  /** Terminal width used to switch horizontal groups to a reachable column. */
  readonly columns?: number;
  readonly emptyLabel?: string;
  readonly disabled?: boolean;
  /** Loading groups retain their selection while making every route inert. */
  readonly loading?: boolean;
  readonly error?: string;
  /** Adds arrow/Home/End routes to each radio item. */
  readonly navigation?: boolean;
  readonly selectCommandId?: string;
}

/**
 * A controlled single-choice group with portable keyboard and pointer routes.
 *
 * The closed semantic vocabulary has no radiogroup role, so the group is a
 * region related to its radio children rather than inventing a new contract.
 */
export const RadioGroup: CatalogueComponent<RadioGroupProps> = (
  props: RadioGroupProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => RadioGroup(resolvedProps));
  }
  const {
    children,
    items,
    selectedId,
    label: sourceLabel = "radio group",
    orientation = "vertical",
    columns,
    emptyLabel: sourceEmptyLabel = "no options",
    disabled = false,
    loading = false,
    error: sourceError,
    navigation = true,
    selectCommandId = "radio-group.select",
    bindings,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_RADIO_GROUP_LABEL_LENGTH, "radio group");
  const emptyLabel = boundedText(sourceEmptyLabel, MAX_RADIO_GROUP_LABEL_LENGTH, "no options");
  const error = boundedOptional(sourceError, MAX_RADIO_GROUP_DESCRIPTION_LENGTH);
  const model = radioGroupModel({
    items,
    selectedId,
    disabled,
    loading,
    columns,
    orientation,
    styleDisabled: rest.style?.interaction?.disabled === true,
  });
  const itemChildren = renderRadioItems({
    items: model.items,
    activeIndex: model.activeIndex,
    loading,
    disabled: model.disabled,
    navigation,
    orientation: model.orientation,
    selectCommandId,
    groupId: rest.id,
    ownerId: rest.id,
  });
  const content = groupContent(itemChildren, emptyLabel, error, children);
  const semanticDescription = groupDescription(rest.semantics?.description, loading, error);
  const relationships = model.items
    .map((item, index) => scopedNodeId(rest.id, "radio", item.id, index))
    .filter((id): id is NonNullable<typeof id> => id !== undefined);

  return NativeView(
    cleanProps({
      ...rest,
      children: content,
      label,
      style: mergeInteraction(
        mergeLayout(rest.style, {
          direction: model.orientation === "vertical" ? "column" : "row",
          gap: rest.style?.layout?.gap ?? 1,
          overflow: rest.style?.layout?.overflow ?? "clip",
        }),
        { disabled: model.disabled, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            ...rest.semantics,
            ...(semanticDescription === undefined ? {} : { description: semanticDescription }),
            value: rest.semantics?.value ?? activeValue(model.active, emptyLabel),
            state: { ...rest.semantics?.state, disabled: model.disabled },
          },
          relationships,
        ),
        "region",
        label,
      ),
      bindings: model.disabled ? disableBindings(bindings) : bindings,
    }),
  );
};

interface RadioGroupModel {
  readonly items: readonly RadioGroupItem[];
  readonly activeIndex: number;
  readonly active: RadioGroupItem | undefined;
  readonly disabled: boolean;
  readonly orientation: "horizontal" | "vertical";
}

function radioGroupModel(options: {
  readonly items: readonly RadioGroupItem[];
  readonly selectedId: UIKey | undefined;
  readonly disabled: boolean;
  readonly loading: boolean;
  readonly columns: number | undefined;
  readonly orientation: "horizontal" | "vertical";
  readonly styleDisabled: boolean;
}): RadioGroupModel {
  const activeIndex = activeTabIndex(options.items, options.selectedId);
  const enabledCount = options.items.reduce(
    (count, item) => count + (item.disabled === true ? 0 : 1),
    0,
  );
  const disabled =
    options.disabled || options.loading || enabledCount === 0 || options.styleDisabled;
  return {
    items: options.items,
    activeIndex,
    active: activeIndex < 0 ? undefined : options.items[activeIndex],
    disabled,
    orientation:
      responsiveMode(boundedColumns(options.columns)) === "narrow"
        ? "vertical"
        : options.orientation,
  };
}

function renderRadioItems(options: {
  readonly items: readonly RadioGroupItem[];
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly disabled: boolean;
  readonly navigation: boolean;
  readonly orientation: "horizontal" | "vertical";
  readonly selectCommandId: string;
  readonly groupId: UIKey | undefined;
  readonly ownerId: UIKey | undefined;
}): UIElement[] {
  return options.items.map((item, index) => {
    const itemDisabled = options.disabled || item.disabled === true;
    const itemLabel = boundedText(item.label, MAX_RADIO_GROUP_LABEL_LENGTH, "option");
    const itemDescription = boundedOptional(item.description, MAX_RADIO_GROUP_DESCRIPTION_LENGTH);
    return Radio({
      id: scopedNodeId(options.ownerId, "radio", item.id, index),
      label: itemLabel,
      value: boundedOptional(item.value, MAX_RADIO_GROUP_LABEL_LENGTH),
      selected: options.activeIndex === index,
      loading: options.loading,
      disabled: itemDisabled,
      bindings: radioBindings({
        commandId: item.commandId ?? options.selectCommandId,
        itemId: item.id,
        label: itemLabel,
        disabled: itemDisabled,
        navigation: options.navigation,
        orientation: options.orientation,
      }),
      semantics: {
        role: "radio",
        ...(itemDescription === undefined ? {} : { description: itemDescription }),
        ...(options.groupId === undefined ? {} : { relationships: [options.groupId] }),
      },
    });
  });
}

function groupContent(
  itemChildren: readonly UIElement[],
  emptyLabel: string,
  error: string | undefined,
  children: UIChild | undefined,
): UIChild[] {
  const content: UIChild[] = [...itemChildren];
  if (itemChildren.length === 0) content.push(Text({ text: emptyLabel, tone: "muted" }));
  if (error !== undefined) content.push(Text({ text: error, tone: "danger" }));
  if (children !== undefined) content.push(children);
  return content;
}

function radioBindings(options: {
  readonly commandId: string;
  readonly itemId: UIKey;
  readonly label: string;
  readonly disabled: boolean;
  readonly navigation: boolean;
  readonly orientation: "horizontal" | "vertical";
}): readonly UIActionBinding[] {
  const activation = actionBindings(
    options.commandId,
    `select ${options.label}`,
    options.disabled,
    ["Enter", " "],
    options.itemId,
  );
  if (!options.navigation) return activation;
  const previousKey = options.orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  const nextKey = options.orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  return Object.freeze([
    ...activation,
    navigationBinding("selection.previous", `previous ${options.label}`, previousKey, options),
    navigationBinding("selection.next", `next ${options.label}`, nextKey, options),
    navigationBinding("selection.first", `first ${options.label}`, "Home", options),
    navigationBinding("selection.last", `last ${options.label}`, "End", options),
  ]);
}

function navigationBinding(
  commandId: string,
  title: string,
  key: string,
  options: { readonly itemId: UIKey; readonly disabled: boolean },
): UIActionBinding {
  return createActionBinding({
    commandId,
    title,
    disabled: options.disabled,
    keyboardRoutes: [{ keys: [key] }],
    pointerRoutes: [],
  });
}

function activeValue(item: RadioGroupItem | undefined, fallback: string): string {
  return item === undefined
    ? fallback
    : boundedText(item.value ?? item.label, MAX_RADIO_GROUP_LABEL_LENGTH, fallback);
}

function groupDescription(
  source: string | undefined,
  loading: boolean,
  error: string | undefined,
): string | undefined {
  const parts = [
    source === undefined ? undefined : boundedOptional(source, MAX_RADIO_GROUP_DESCRIPTION_LENGTH),
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ].filter((part): part is string => part !== undefined && part.length > 0);
  return parts.length === 0 ? undefined : parts.join("; ");
}

function boundedOptional(value: string | undefined, maximum: number): string | undefined {
  if (value === undefined) return undefined;
  const bounded = boundedText(value, maximum, "");
  return bounded.length === 0 ? undefined : bounded;
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = value.replace(/[\r\n]+/gu, " ").trim();
  if (normalized.length === 0) return fallback;
  return Array.from(normalized).slice(0, maximum).join("");
}
