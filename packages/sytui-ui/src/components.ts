import {
  Input as NativeInput,
  Text as NativeText,
  View as NativeView,
  type InputProps as NativeInputProps,
  type TextProps as NativeTextProps,
  type UICommonProps,
  type UIElement,
  type UIProps,
  type UISemantics,
  type UIStyle,
} from "@sytui/jsx";

export interface StackProps extends UICommonProps {
  readonly direction?: "column" | "row";
  readonly gap?: number;
}

export interface SidebarProps extends UICommonProps {
  readonly label?: string;
  readonly width?: number;
}

export interface NavbarProps extends UICommonProps {
  readonly label?: string;
}

export interface PanelProps extends UICommonProps {
  readonly label?: string;
}

export interface FocusableProps extends UICommonProps {
  readonly label?: string;
  readonly role?: UISemantics["role"];
  readonly disabled?: boolean;
}

export interface ButtonProps extends FocusableProps {
  readonly commandId?: string;
}

export interface TextProps extends NativeTextProps {
  readonly tone?: "default" | "muted" | "accent" | "danger" | "success";
}

export interface InputProps extends NativeInputProps {
  readonly label?: string;
  readonly disabled?: boolean;
}

export const Stack = (props: StackProps): UIElement => {
  const { children, direction = "column", gap = 0, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      style: mergeLayout(rest.style, { direction, gap }),
    }),
  );
};

export const Sidebar = (props: SidebarProps): UIElement => {
  const { children, label = "sidebar", width = 24, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "column", width: cells(width) }),
      semantics: withRole(rest.semantics, "list", label),
    }),
  );
};

export const Navbar = (props: NavbarProps): UIElement => {
  const { children, label = "navigation", ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayout(rest.style, { direction: "row", height: cells(1) }),
      semantics: withRole(rest.semantics, "application", label),
    }),
  );
};

export const Panel = (props: PanelProps): UIElement => {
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

export const Focusable = (props: FocusableProps): UIElement => {
  const { children, label = "focusable", role = "region", disabled = false, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
    }),
  );
};

export const Button = (props: ButtonProps): UIElement => {
  const {
    children,
    label = "button",
    role = "button",
    disabled = false,
    commandId = "button.activate",
    bindings,
    ...rest
  } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
      bindings:
        bindings ??
        Object.freeze([
          {
            commandId,
            title: label,
            disabled,
            keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
            pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
          },
        ]),
    }),
  );
};

export const Text = (props: TextProps): UIElement => {
  const { tone = "default", ...rest } = props;
  const foreground =
    tone === "muted"
      ? "bright-black"
      : tone === "accent"
        ? "cyan"
        : tone === "danger"
          ? "red"
          : tone === "success"
            ? "green"
            : undefined;
  const style = foreground === undefined ? rest.style : mergePaint(rest.style, { foreground });
  return NativeText(cleanProps({ ...rest, style }));
};

export const Input = (props: InputProps): UIElement => {
  const { label = "input", disabled = false, ...rest } = props;
  return NativeInput(
    cleanProps({
      ...rest,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), "textbox", label),
      bindings:
        rest.bindings ??
        Object.freeze([
          {
            commandId: "input.focus",
            title: "focus input",
            disabled,
            keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
            pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
          },
        ]),
    }),
  );
};

function cells(value: number): Readonly<{ readonly kind: "cells"; readonly value: number }> {
  return Object.freeze({ kind: "cells", value: Math.max(0, Math.floor(value)) });
}

function mergeLayout(
  style: UIStyle | undefined,
  patch: Readonly<{
    readonly direction?: "column" | "row";
    readonly width?: Readonly<{ readonly kind: "cells"; readonly value: number }>;
    readonly height?: Readonly<{ readonly kind: "cells"; readonly value: number }>;
    readonly gap?: number;
  }>,
): UIStyle {
  return {
    ...style,
    layout: { ...style?.layout, ...patch },
  };
}

function mergeInteraction(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly disabled: boolean; readonly focusable: boolean }>,
): UIStyle {
  return {
    ...style,
    interaction: { ...style?.interaction, ...patch },
  };
}

function mergePaint(
  style: UIStyle | undefined,
  patch: Readonly<{ readonly foreground: string }>,
): UIStyle {
  return { ...style, paint: { ...style?.paint, ...patch } };
}

function withRole(
  semantics: UISemanticsPatch | undefined,
  role: UISemantics["role"],
  fallbackName: string,
): UISemantics {
  return { ...semantics, role, name: semantics?.name ?? fallbackName };
}

type UISemanticsPatch = Omit<UISemantics, "role">;

function withDisabled(
  semantics: UISemanticsPatch | undefined,
  disabled: boolean,
): UISemanticsPatch | undefined {
  return { ...semantics, state: { ...semantics?.state, disabled } };
}

function cleanProps(props: Readonly<Record<string, unknown>>): UIProps {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean;
}
