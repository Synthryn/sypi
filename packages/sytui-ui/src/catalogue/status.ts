import type { CatalogueComponent } from "../component-types.ts";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UIKey,
  type UISemantics,
} from "@sytui/jsx";
import { cells, mergeLayout } from "../component-helpers.ts";
import { cleanProps, scopedNodeId, scopedView } from "../component-utils.ts";
import { Button, Text } from "../controls.ts";

export type CatalogueTone = "default" | "muted" | "accent" | "danger" | "success";

export interface StatusBarItem {
  readonly id: UIKey;
  readonly label: string;
  readonly value?: string | number | bigint;
  readonly description?: string;
  readonly tone?: CatalogueTone;
  readonly commandId?: string;
  readonly disabled?: boolean;
}

export interface StatusBarProps extends UICommonProps {
  readonly items?: readonly StatusBarItem[];
  readonly label?: string;
  readonly separator?: string;
  readonly emptyLabel?: string;
  /** Compact mode retains the value while shortening visual labels. */
  readonly compact?: boolean;
}

/** A one-line live status surface with optional keyboard/mouse actions. */
export const StatusBar: CatalogueComponent<StatusBarProps> = (props: StatusBarProps): UIElement => {
  const {
    children,
    items = [],
    label = "status",
    separator = " | ",
    emptyLabel = "no status",
    compact = false,
    ...rest
  } = props;
  const entries =
    items.length === 0
      ? [Text({ text: emptyLabel, tone: "muted" })]
      : intersperse(
          items.map((item, index) => statusItem(item, compact, rest.id, index)),
          Text({ text: separator, tone: "muted" }),
        );
  return NativeView(
    cleanProps({
      ...rest,
      children: children === undefined ? entries : [...entries, children],
      label,
      style: mergeLayout(rest.style, {
        direction: "row",
        height: cells(1),
        gap: rest.style?.layout?.gap ?? 1,
        overflow: rest.style?.layout?.overflow ?? "scroll",
      }),
      semantics: statusSemantics(rest.semantics, label, items.length),
    }),
  );
};

function statusItem(
  item: StatusBarItem,
  compact: boolean,
  ownerId: UIKey | undefined,
  index: number,
): UIElement {
  const value = item.value === undefined ? undefined : String(item.value);
  const visual = compact
    ? (value ?? item.label)
    : value === undefined
      ? item.label
      : `${item.label}: ${value}`;
  const text = Text({ text: visual, tone: item.tone });
  if (item.commandId === undefined) {
    return scopedView(
      cleanProps({
        label: item.label,
        children: text,
        style: { layout: { direction: "row", overflow: "clip" } },
        semantics: {
          role: "status",
          name: item.label,
          ...(value === undefined ? {} : { value }),
          ...(item.description === undefined ? {} : { description: item.description }),
        },
      }),
      ownerId,
      "status-item",
      item.id,
      index,
    );
  }
  return Button({
    id: scopedNodeId(ownerId, "status-item", item.id, index),
    label: item.label,
    commandId: item.commandId,
    disabled: item.disabled,
    children: text,
    semantics: {
      role: "button",
      name: item.label,
      ...(value === undefined ? {} : { value }),
      ...(item.description === undefined ? {} : { description: item.description }),
    },
  });
}

function statusSemantics(
  source: UISemantics | undefined,
  label: string,
  itemCount: number,
): UISemantics {
  return {
    ...source,
    role: "status",
    name: source?.name ?? label,
    value: source?.value ?? `${String(itemCount)} status items`,
    live: source?.live ?? "polite",
  };
}

function intersperse(items: readonly UIElement[], separator: UIElement): readonly UIElement[] {
  const result: UIElement[] = [];
  items.forEach((item, index) => {
    if (index > 0) result.push(separator);
    result.push(item);
  });
  return result;
}
