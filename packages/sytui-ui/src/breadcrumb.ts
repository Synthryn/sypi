import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIKey,
} from "@sytui/jsx";
import { Button, Text } from "./controls.ts";
import { mergeLayout, withRole } from "./component-helpers.ts";
import { boundedComponentId, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";

export const MAX_BREADCRUMB_ITEMS = 64;
export const MAX_BREADCRUMB_LABEL_LENGTH = 512;
export const MAX_BREADCRUMB_SEPARATOR_LENGTH = 16;

export interface BreadcrumbItem {
  readonly id: UIKey;
  readonly label: string;
  readonly disabled?: boolean;
  readonly current?: boolean;
  readonly commandId?: string;
}

export interface BreadcrumbProps extends UICommonProps {
  readonly items: readonly BreadcrumbItem[];
  readonly label?: string;
  readonly currentId?: UIKey;
  /** The separator is rendered as a non-interactive semantic separator. */
  readonly separator?: string;
}

/** A bounded, keyboard/pointer-parity path navigator for nested workspaces. */
export const Breadcrumb: CatalogueComponent<BreadcrumbProps> = (
  props: BreadcrumbProps,
): UIElement => {
  const { children, items, label = "breadcrumb", currentId, separator = "›", id, ...rest } = props;
  const boundedItems = items.slice(0, MAX_BREADCRUMB_ITEMS);
  const safeSeparator = boundedText(separator, MAX_BREADCRUMB_SEPARATOR_LENGTH, ">");
  const childrenForPath: UIChild[] = [];
  for (let index = 0; index < boundedItems.length; index += 1) {
    const item = boundedItems[index];
    if (item === undefined) continue;
    if (index > 0) {
      childrenForPath.push(
        Text({
          text: safeSeparator,
          semantics: { role: "separator", name: "breadcrumb separator", value: safeSeparator },
          style: { paint: { foreground: "muted" } },
        }),
      );
    }
    const safeLabel = boundedText(item.label, MAX_BREADCRUMB_LABEL_LENGTH, "item");
    const current = item.current === true || sameKey(item.id, currentId);
    if (current) {
      childrenForPath.push(
        Text({
          id: suffixedId(id, item.id, index),
          text: safeLabel,
          label: safeLabel,
          semantics: withRole(
            {
              state: { selected: true },
              value: "current",
            },
            "link",
            safeLabel,
          ),
          style: { paint: { foreground: "accent", emphasis: ["bold"] } },
        }),
      );
      continue;
    }
    childrenForPath.push(
      Button({
        id: suffixedId(id, item.id, index),
        label: safeLabel,
        children: Text({ text: safeLabel }),
        commandId: item.commandId ?? "breadcrumb.navigate",
        disabled: item.disabled,
        style: { layout: { padding: 0 } },
      }),
    );
  }
  if (children !== undefined) childrenForPath.push(children);
  return NativeView(
    cleanProps({
      ...rest,
      id,
      label,
      children: childrenForPath,
      style: mergeLayout(rest.style, {
        direction: "row",
        width: { kind: "percent", basisPoints: 10_000 },
        overflow: rest.style?.layout?.overflow ?? "clip",
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          value: `${String(boundedItems.length)} breadcrumb items`,
        },
        "list",
        label,
      ),
    }),
  );
};

function sameKey(left: UIKey, right: UIKey | undefined): boolean {
  return right !== undefined && String(left) === String(right);
}

function suffixedId(parent: UIKey | undefined, item: UIKey, index: number): UIKey | undefined {
  return parent === undefined
    ? undefined
    : boundedComponentId(`${String(parent)}:item:${String(item)}:${String(index)}`);
}

function boundedText(value: string, maximum: number, fallback: string): string {
  const normalized = typeof value === "string" && value.length > 0 ? value : fallback;
  return normalized.length <= maximum ? normalized : normalized.slice(0, maximum);
}
