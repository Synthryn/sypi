import {
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";

export interface KeyboardLegendItem {
  readonly label: string;
  readonly keys: readonly string[];
}

export interface KeyboardLegendProps extends UICommonProps {
  readonly items: readonly KeyboardLegendItem[];
  readonly label?: string;
  /** Controlled expansion state, normally derived from the focused surface. */
  readonly expanded?: boolean;
  /** Convenience focus signal for callers that do not need separate state. */
  readonly focused?: boolean;
  readonly emptyLabel?: string;
}

/** Displays complete keyboard help while allowing a focused compact legend to expand. */
export const KeyboardLegend = (props: KeyboardLegendProps): UIElement => {
  const {
    children,
    items,
    label = "keyboard shortcuts",
    expanded,
    focused,
    emptyLabel = "no shortcuts",
    ...rest
  } = props;
  const isExpanded = expanded ?? focused ?? true;
  const entries =
    items.length === 0
      ? [NativeText({ text: emptyLabel, style: { paint: { emphasis: ["dim"] } } })]
      : items.map((item) => legendItem(item, isExpanded));
  return NativeView(
    cleanProps({
      ...rest,
      children: children ?? entries,
      label,
      style: legendStyle(rest.style, isExpanded),
      semantics: legendSemantics(rest.semantics, label, isExpanded, items.length),
    }),
  );
};

function legendItem(item: KeyboardLegendItem, expanded: boolean): UIElement {
  const keys = item.keys.length === 0 ? "unbound" : item.keys.join(" / ");
  const text = expanded ? `${keys}  ${item.label}` : `${keys} ${item.label}`;
  return NativeView(
    cleanProps({
      children: NativeText({ text }),
      label: item.label,
      style: {
        layout: {
          direction: "row",
          width: { kind: "percent", basisPoints: 10_000 },
          overflow: "clip",
        },
      },
      semantics: { role: "listitem", name: item.label, value: keys },
    }),
  );
}

function legendStyle(style: UIStyle | undefined, expanded: boolean): UIStyle {
  return {
    ...style,
    layout: {
      ...style?.layout,
      direction: expanded ? "column" : "row",
      width: style?.layout?.width ?? { kind: "percent", basisPoints: 10_000 },
      overflow: style?.layout?.overflow ?? "scroll",
    },
  };
}

function legendSemantics(
  source: UISemantics | undefined,
  label: string,
  expanded: boolean,
  itemCount: number,
): UISemantics {
  return {
    ...source,
    role: "list",
    name: source?.name ?? label,
    value: source?.value ?? `${itemCount} shortcuts`,
    state: { ...source?.state, expanded },
  };
}

function cleanProps(props: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
