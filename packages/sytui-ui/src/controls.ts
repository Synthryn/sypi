import {
  Input as NativeInput,
  Text as NativeText,
  View as NativeView,
  type UIElement,
} from "@sytui/jsx";
import {
  appendEmphasis,
  disableBindings,
  mergeInteraction,
  mergePaint,
  withDisabled,
  withRole,
  withValue,
} from "./component-helpers.ts";
import { actionBindings, cleanProps } from "./component-utils.ts";
import type { ButtonProps, InputProps, TextProps } from "./component-types.ts";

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
  const { label = "input", disabled = false, controller, ...rest } = props;
  const multiline = rest.multiline === true;
  const value = controller?.snapshot.value ?? rest.value;
  const cursor = controller?.snapshot.cursor ?? rest.cursor;
  const selectionStart = controller?.snapshot.selectionStart ?? rest.selectionStart;
  const selectionEnd = controller?.snapshot.selectionEnd ?? rest.selectionEnd;
  return NativeInput(
    cleanProps({
      ...rest,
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

export type { ButtonProps, InputProps, TextProps };
