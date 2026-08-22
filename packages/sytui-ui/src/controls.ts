import {
  Input as NativeInput,
  Text as NativeText,
  View as NativeView,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import {
  appendEmphasis,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergePaint,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import type { ButtonProps, InputProps, TextProps } from "./component-types.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

export const Button = (props: ButtonProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label = "button",
    role = "button",
    disabled = false,
    commandId = "button.activate",
    bindings,
    ...rest
  } = props;
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-button"] : undefined,
    disabled ? "dim fg-muted" : undefined,
  );
  return NativeView(
    cleanProps({
      ...rest,
      children,
      className: mergeUIClassName(visualClassName, sourceClassName),
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
      bindings:
        bindings === undefined
          ? actionBindings(commandId, label, disabled, ["Enter", " "])
          : disabled
            ? disableBindings(bindings)
            : bindings,
    }),
  );
};

export const Text = (props: TextProps): UIElement => {
  const { tone = "default", ...rest } = props;
  const style =
    tone === "muted"
      ? mergePaint(rest.style, {
          foreground: "muted",
          emphasis: appendEmphasis(rest.style?.paint?.emphasis, "dim"),
        })
      : (() => {
          const foreground =
            tone === "accent"
              ? "accent"
              : tone === "danger"
                ? "danger"
                : tone === "success"
                  ? "success"
                  : undefined;
          return foreground === undefined ? rest.style : mergePaint(rest.style, { foreground });
        })();
  return NativeText(cleanProps({ ...rest, style }));
};

export const Input = (props: InputProps): UIElement => {
  const {
    className: sourceClassName,
    label = "input",
    disabled = false,
    controller,
    ...rest
  } = props;
  const multiline = rest.multiline === true;
  const value = controller?.snapshot.value ?? rest.value;
  const cursor = controller?.snapshot.cursor ?? rest.cursor;
  const selectionStart = controller?.snapshot.selectionStart ?? rest.selectionStart;
  const selectionEnd = controller?.snapshot.selectionEnd ?? rest.selectionEnd;
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-input"] : undefined,
    disabled ? "dim fg-muted" : undefined,
  );
  return NativeInput(
    cleanProps({
      ...rest,
      className: mergeUIClassName(visualClassName, sourceClassName),
      cursor,
      selectionStart,
      selectionEnd,
      value,
      multiline,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(
        withValue(withDisabled(rest.semantics, disabled), value),
        "textbox",
        label,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings("input.focus", "focus input", disabled, [
              multiline ? "Control+Enter" : "Enter",
            ])
          : disabled
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

export interface RadioProps extends UICommonProps {
  readonly label?: string;
  /** Controlled selection state. `selected` is an ergonomic alias for `checked`. */
  readonly checked?: boolean;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly commandId?: string;
  readonly value?: string;
}

/** A controlled single-choice control with paired keyboard and pointer routes. */
export const Radio = (props: RadioProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label = "radio",
    checked,
    selected,
    disabled = false,
    commandId = "radio.select",
    value,
    ...rest
  } = props;
  const isSelected = selected ?? checked ?? false;
  const unavailable = disabled || rest.style?.interaction?.disabled === true;
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-button"] : undefined,
    unavailable ? "dim fg-muted" : undefined,
  );
  const marker = isSelected ? "(*)" : "( )";
  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(visualClassName, sourceClassName),
      label,
      children: [
        Text({ text: `${marker} ${label}` }),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(mergeLayout(rest.style, { direction: "row", overflow: "clip" }), {
        disabled: unavailable,
        focusable: true,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(value === undefined ? {} : { value }),
          state: {
            ...rest.semantics?.state,
            checked: isSelected,
            selected: isSelected,
            disabled: unavailable,
          },
        },
        "checkbox",
        label,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings(commandId, `select ${label}`, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

export interface SwitchProps extends UICommonProps {
  readonly label?: string;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  /** Loading switches retain their state but cannot be activated. */
  readonly loading?: boolean;
  readonly commandId?: string;
}

/** A controlled on/off switch with a text fallback that survives no-colour hosts. */
export const Switch = (props: SwitchProps): UIElement => {
  const {
    children,
    className: sourceClassName,
    label = "switch",
    checked = false,
    disabled = false,
    loading = false,
    commandId = "switch.toggle",
    ...rest
  } = props;
  const unavailable = disabled || loading || rest.style?.interaction?.disabled === true;
  const visualClassName = mergeUIClassName(
    rest.style?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-button"] : undefined,
    unavailable ? "dim fg-muted" : undefined,
  );
  const state = loading ? "loading" : checked ? "on" : "off";
  const descriptionParts = [rest.semantics?.description, loading ? "loading" : undefined].filter(
    (part): part is string => part !== undefined && part.length > 0,
  );
  return NativeView(
    cleanProps({
      ...rest,
      className: mergeUIClassName(visualClassName, sourceClassName),
      label,
      children: [
        Text({ text: `[${state}] ${label}` }),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeInteraction(mergeLayout(rest.style, { direction: "row", overflow: "clip" }), {
        disabled: unavailable,
        focusable: true,
      }),
      semantics: withRole(
        {
          ...rest.semantics,
          ...(descriptionParts.length === 0 ? {} : { description: descriptionParts.join("; ") }),
          state: { ...rest.semantics?.state, checked, disabled: unavailable },
          value: rest.semantics?.value ?? state,
        },
        "checkbox",
        label,
      ),
      bindings:
        rest.bindings === undefined
          ? actionBindings(commandId, `toggle ${label}`, unavailable, ["Enter", " "])
          : unavailable
            ? disableBindings(rest.bindings)
            : rest.bindings,
    }),
  );
};

export type { ButtonProps, InputProps, TextProps };
