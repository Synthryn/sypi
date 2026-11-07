/** @jsxImportSource @sytui/react */
import {
  type DialogProps,
  type ReactCatalogueProps,
  type SelectProps,
  Button as KitButton,
  ConfirmDialog as KitConfirmDialog,
  Dialog as KitDialog,
  Input as KitInput,
  RichText as KitRichText,
  Select as KitSelect,
  Switch as KitSwitch,
  Text as KitText,
} from "@sytui/react";
import type {
  ButtonProps,
  ConfirmDialogProps,
  InputProps,
  RichTextProps,
  SwitchProps,
  TextProps,
} from "sytui/ui";
import { appearanceTextColor } from "../presentation/select.ts";
import { fill, ink, useShellPalette } from "./settings-shell.tsx";

/**
 * The kit controls under the active palette. The kit paints from its fixed theme tokens, so in
 * Paper or Monochrome a bare control keeps the dark theme's surface and ink; these wrappers give
 * every control the palette's, and an explicit `style.paint` from the caller still wins.
 * Without a palette they are the kit controls.
 */
type Props<P extends object> = ReactCatalogueProps<P>;
type Style = { readonly paint?: object } | undefined;

const withPaint = <S extends Style>(style: S, paint: object | undefined) =>
  ({ ...style, paint: { ...paint, ...style?.paint } }) as NonNullable<S>;

export function Button(props: Props<ButtonProps>) {
  const palette = useShellPalette();
  if (!palette || props.variant === "danger") return <KitButton {...props} />;
  const paint =
    props.variant === "primary"
      ? {
          background: palette.coral,
          border: palette.coral,
          foreground: appearanceTextColor(
            palette.actionForeground,
            palette.coral,
            palette.contrast,
          ),
        }
      : fill(palette, "raised", "line", "text").paint;
  return <KitButton {...props} style={withPaint(props.style, paint)} />;
}

export function Input(props: Props<InputProps>) {
  const palette = useShellPalette();
  return palette ? (
    <KitInput
      {...props}
      style={withPaint(props.style, fill(palette, "surface", "line", "text").paint)}
    />
  ) : (
    <KitInput {...props} />
  );
}

export function Select(props: Props<SelectProps>) {
  const palette = useShellPalette();
  return palette ? (
    <KitSelect
      {...props}
      style={withPaint(props.style, fill(palette, "raised", "line", "text").paint)}
      partStyles={{
        trigger: { style: fill(palette, "raised", "line", "text") },
        // `popover` is the transparent full-screen overlay root; painting it would blank the editor behind the list.
        panel: { style: fill(palette, "raised", "line", "text") },
        item: { style: fill(palette, "raised", undefined, "text") },
        ...props.partStyles,
      }}
    />
  ) : (
    <KitSelect {...props} />
  );
}

export function Switch(props: Props<SwitchProps>) {
  const palette = useShellPalette();
  return palette ? (
    <KitSwitch {...props} style={withPaint(props.style, ink(palette, "text").paint)} />
  ) : (
    <KitSwitch {...props} />
  );
}

/** Plain text takes the palette's ink; status classes (danger, success, warning) keep the kit's. */
export function Text(props: Props<TextProps>) {
  const palette = useShellPalette();
  if (!palette) return <KitText {...props} />;
  const className = typeof props.className === "string" ? props.className : "";
  if (/\bfg-(danger|success|warning)\b/.test(className)) return <KitText {...props} />;
  const role =
    props.tone === "muted" || /\bfg-muted\b/.test(className)
      ? "muted"
      : props.tone === "accent" || /\bfg-accent\b/.test(className)
        ? "accent"
        : "text";
  return <KitText {...props} style={withPaint(props.style, ink(palette, role).paint)} />;
}

export function RichText(props: Props<RichTextProps>) {
  const palette = useShellPalette();
  if (!palette) return <KitRichText {...props} />;
  const text = { style: ink(palette, "text") };
  return (
    <KitRichText
      {...props}
      partStyles={{
        root: text,
        paragraph: text,
        item: text,
        quote: text,
        ...props.partStyles,
      }}
    />
  );
}

export function Dialog(props: Props<DialogProps>) {
  const palette = useShellPalette();
  if (!palette) return <KitDialog {...props} />;
  return (
    <KitDialog
      {...props}
      style={withPaint(props.style, {
        ...fill(palette, "raised", undefined, "text").paint,
        border: palette.coral,
      })}
      partStyles={{
        title: { style: ink(palette, "text", "raised") },
        description: { style: ink(palette, "muted", "raised") },
        close: { style: fill(palette, "raised", "line", "text") },
        ...props.partStyles,
      }}
    />
  );
}

export function ConfirmDialog(props: Props<ConfirmDialogProps>) {
  const palette = useShellPalette();
  return palette ? (
    <KitConfirmDialog
      {...props}
      style={withPaint(props.style, fill(palette, "raised", undefined, "text").paint)}
    />
  ) : (
    <KitConfirmDialog {...props} />
  );
}
