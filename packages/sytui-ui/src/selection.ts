import { View as NativeView, type UIElement, type UILayoutStyle } from "@sytui/jsx";
import { mergeLayout, withRole } from "./component-helpers.ts";
import { Text } from "./controls.ts";
import { UI_THEME_GLYPHS } from "./theme.ts";
import { cleanProps } from "./component-utils.ts";

/** A renderer-owned marker keeps selection visible without changing the label text. */
export function selectionMarker(): UIElement {
  return Text({ text: UI_THEME_GLYPHS.selection.unicode, glyph: "selection" });
}

export function selectionLine(label: string): UIElement {
  return NativeView(
    cleanProps({
      children: [selectionMarker(), Text({ text: label })],
      style: mergeLayout(undefined, { direction: "row", overflow: "clip" }),
    }),
  );
}

export function selectionCell(text: string, label: string, style: UILayoutStyle): UIElement {
  return NativeView(
    cleanProps({
      children: [selectionMarker(), Text({ text, label })],
      style: mergeLayout(undefined, { ...style, direction: "row" }),
      semantics: withRole({}, "cell", label),
    }),
  );
}
