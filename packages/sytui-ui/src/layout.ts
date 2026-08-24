import { View as NativeView, type UIElement } from "@sytui/jsx";
import {
  cells,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  withDisabled,
  withExpanded,
  withRole,
} from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type {
  CatalogueComponent,
  ButtonProps,
  FocusableProps,
  NavbarProps,
  PanelProps,
  SidebarProps,
  StackProps,
} from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

export const Stack: CatalogueComponent<StackProps> = (props: StackProps): UIElement => {
  const { children, direction = "column", gap, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      style: mergeLayout(rest.style, { direction, ...(gap === undefined ? {} : { gap }) }),
    }),
  );
};

export const Sidebar: CatalogueComponent<SidebarProps> = (props: SidebarProps): UIElement => {
  const { children, label = "sidebar", width = 24, expanded, collapsedWidth = 3, ...rest } = props;
  const isExpanded = expanded ?? true;
  const effectiveWidth = isExpanded ? width : Math.min(width, collapsedWidth);
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "column", width: cells(effectiveWidth) }),
      semantics: withRole(
        expanded === undefined ? rest.semantics : withExpanded(rest.semantics, isExpanded),
        "list",
        label,
      ),
    }),
  );
};

export const Navbar: CatalogueComponent<NavbarProps> = (props: NavbarProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Navbar(resolvedProps));
  }
  const { children, columns, label = "navigation", ...rest } = props;
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, {
        direction: narrow ? "column" : "row",
        ...(narrow
          ? {
              width: { kind: "percent", basisPoints: 10_000 },
              overflow: rest.style?.layout?.overflow ?? "clip",
            }
          : { height: cells(1) }),
      }),
      semantics: withRole(rest.semantics, "application", label),
    }),
  );
};

export const Panel: CatalogueComponent<PanelProps> = (props: PanelProps): UIElement => {
  const { children, label = "panel", ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "column" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

export const Focusable: CatalogueComponent<FocusableProps> = (props: FocusableProps): UIElement => {
  const { children, label = "focusable", role = "region", disabled = false, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
      bindings: disabled ? disableBindings(rest.bindings) : rest.bindings,
    }),
  );
};

export type { ButtonProps, FocusableProps, NavbarProps, PanelProps, SidebarProps, StackProps };
